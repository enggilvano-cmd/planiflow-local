/**
 * Regressão (item 3): edições/exclusões de registros criados offline não podem
 * se perder quando a criação sincroniza numa rodada diferente.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const invoke = vi.fn();
const rpc = vi.fn();
const insertResult = { data: { id: 'acc-real' } as unknown, error: null as unknown };
const chain: Record<string, unknown> = {};
for (const m of ['update', 'delete', 'eq', 'insert', 'select']) {
  chain[m] = vi.fn(() => chain);
}
chain.single = vi.fn(async () => insertResult);
chain.then = (resolve: (v: unknown) => void) => resolve({ error: null });

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: 'user-1' } } })) },
    functions: { invoke: (...a: unknown[]) => invoke(...a) },
    rpc: (...a: unknown[]) => rpc(...a),
    from: vi.fn(() => chain),
  },
}));

// IndexedDB simulado: o mapa persiste entre "rodadas"
const persistedMap = new Map<string, string>();
vi.mock('@/lib/offlineDatabase', () => ({
  offlineDatabase: {
    getTempIdMap: vi.fn(async () => new Map(persistedMap)),
    saveTempIdMapping: vi.fn(async (t: string, r: string) => { persistedMap.set(t, r); }),
    getCategories: vi.fn(async () => []),
  },
}));

const queue = {
  getAll: vi.fn(),
  dequeue: vi.fn(async () => {}),
  updateRetries: vi.fn(async () => {}),
  markAsFailed: vi.fn(async () => {}),
  updateData: vi.fn(async () => {}),
};
vi.mock('@/lib/offlineQueue', () => ({ offlineQueue: queue }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

const { offlineSync } = await import('@/lib/offlineSync');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mgr = offlineSync as any;

let seq = 0;
const op = (type: string, data: Record<string, unknown>, retries = 0) => ({
  id: `op-${type}-${++seq}`, type, data, timestamp: seq, retries, status: 'pending',
});
const txCreate = (tempId: string) => op('transaction', {
  id: tempId, description: 'Café', amount: 5, date: '2026-12-01', type: 'expense', account_id: 'acc-1', status: 'completed',
});

describe('offlineSync — IDs temporários entre rodadas', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // descarta respostas "Once" que sobraram de um teste anterior
    invoke.mockReset();
    rpc.mockReset();
    persistedMap.clear();
    vi.spyOn(mgr, 'detectConflicts').mockResolvedValue(undefined);
    vi.spyOn(mgr, 'syncDataFromServer').mockResolvedValue(undefined);
  });

  it('criação numa rodada, edição na seguinte: a edição usa o ID real', async () => {
    invoke.mockResolvedValueOnce({ data: { success: true, transaction: { id: 'tx-real' } }, error: null });
    queue.getAll.mockResolvedValueOnce([txCreate('temp-1')]);
    await mgr.performSync();
    expect(persistedMap.get('temp-1')).toBe('tx-real');

    // Rodada 2: só a edição (a criação já saiu da fila)
    invoke.mockResolvedValueOnce({ data: { success: true }, error: null });
    const edit = op('edit', { transaction_id: 'temp-1', updates: { amount: 7 } });
    queue.getAll.mockResolvedValueOnce([edit]);
    await mgr.performSync();

    expect(invoke).toHaveBeenLastCalledWith('atomic-edit-transaction',
      { body: expect.objectContaining({ transaction_id: 'tx-real' }) });
    expect(queue.dequeue).toHaveBeenCalledWith(edit.id);
  });

  it('criação numa rodada, exclusão na seguinte: exclui o ID real (antes ficava "fantasma" no servidor)', async () => {
    persistedMap.set('temp-2', 'tx-real-2');
    rpc.mockResolvedValue({ data: [{ success: true, deleted_count: 1 }], error: null });
    queue.getAll.mockResolvedValueOnce([op('delete', { p_transaction_id: 'temp-2' })]);
    await mgr.performSync();
    expect(rpc).toHaveBeenCalledWith('atomic_delete_transaction',
      expect.objectContaining({ p_transaction_id: 'tx-real-2' }));
  });

  it('criação falha nesta rodada: a edição dependente é ADIADA (fica na fila, sem gastar tentativa)', async () => {
    const create = txCreate('temp-3');
    const edit = op('edit', { transaction_id: 'temp-3', updates: { amount: 9 } });
    invoke.mockResolvedValueOnce({ data: null, error: { message: 'Failed to fetch' } });
    queue.getAll.mockResolvedValueOnce([create, edit]);
    await mgr.performSync();

    expect(invoke).toHaveBeenCalledTimes(1); // a edição não foi enviada
    expect(queue.dequeue).not.toHaveBeenCalled();
    expect(queue.updateRetries).toHaveBeenCalledTimes(1);
    expect(queue.updateRetries).toHaveBeenCalledWith(create.id, 1); // só a criação gastou tentativa
    expect(queue.markAsFailed).not.toHaveBeenCalled();
  });

  it('exclusão adiada também não é dada como concluída enquanto a criação está na fila', async () => {
    const create = txCreate('temp-4');
    const del = op('delete', { p_transaction_id: 'temp-4' });
    invoke.mockResolvedValueOnce({ data: null, error: { message: 'Failed to fetch' } });
    queue.getAll.mockResolvedValueOnce([create, del]);
    await mgr.performSync();
    expect(queue.dequeue).not.toHaveBeenCalledWith(del.id);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('criação e edição na MESMA rodada continuam funcionando', async () => {
    invoke
      .mockResolvedValueOnce({ data: { success: true, transaction: { id: 'tx-5' } }, error: null })
      .mockResolvedValueOnce({ data: { success: true }, error: null });
    const create = txCreate('temp-5');
    const edit = op('edit', { id: 'temp-5', updates: { amount: 1 } });
    queue.getAll.mockResolvedValueOnce([create, edit]);
    await mgr.performSync();
    expect(invoke.mock.calls[1][1].body.transaction_id).toBe('tx-5');
    expect(queue.dequeue).toHaveBeenCalledTimes(2);
  });

  it('exclusão de registro que nunca chegou ao servidor e não está mais na fila: concluída sem chamar o servidor', async () => {
    const del = op('delete', { p_transaction_id: 'temp-6' });
    queue.getAll.mockResolvedValueOnce([del]);
    await mgr.performSync();
    expect(rpc).not.toHaveBeenCalled();
    expect(queue.dequeue).toHaveBeenCalledWith(del.id);
  });

  it('edição de registro cuja criação falhou de vez: falha permanente visível (não some em silêncio)', async () => {
    const edit = op('edit', { transaction_id: 'temp-7', updates: { amount: 1 } });
    queue.getAll.mockResolvedValueOnce([edit]);
    await mgr.performSync();
    expect(invoke).not.toHaveBeenCalled();
    expect(queue.dequeue).not.toHaveBeenCalled();
    expect(queue.markAsFailed).toHaveBeenCalledWith(edit.id, expect.stringContaining('temp-7'));
  });

  it('criação já mapeada numa rodada anterior não é reenviada (conta seria duplicada)', async () => {
    persistedMap.set('temp-acc', 'acc-real');
    const create = op('add_account', { id: 'temp-acc', name: 'Nubank', type: 'checking', balance: 0 });
    queue.getAll.mockResolvedValueOnce([create]);
    await mgr.performSync();
    expect(chain.insert).not.toHaveBeenCalled();
    expect(queue.dequeue).toHaveBeenCalledWith(create.id);
  });

  it('conta criada offline: transferência e parcelas que a usam recebem o ID real (campos antes não cobertos)', async () => {
    insertResult.data = { id: 'acc-real-9' };
    invoke.mockResolvedValue({ data: { success: true, replayed: false }, error: null });
    rpc.mockResolvedValue({ data: [{ success: true, transaction_id: 'p1' }], error: null });
    const createAcc = op('add_account', { id: 'temp-acc9', name: 'Nova', type: 'checking', balance: 0 });
    const transfer = op('transfer', { from_account_id: 'temp-acc9', to_account_id: 'acc-2', amount: 5, date: '2026-12-01' });
    const inst = op('add_installments', {
      transactions: [{ description: 'P1', amount: 1, date: '2026-12-01', type: 'expense', account_id: 'temp-acc9', status: 'pending' }],
      total_installments: 1,
    });
    queue.getAll.mockResolvedValueOnce([createAcc, transfer, inst]);
    await mgr.performSync();

    expect(invoke.mock.calls[0][1].body.transfer.from_account_id).toBe('acc-real-9');
    expect(rpc.mock.calls[0][1].p_account_id).toBe('acc-real-9');
    expect(queue.dequeue).toHaveBeenCalledTimes(3);
  });

  it('a resolução não altera os dados guardados na fila (cópia profunda)', async () => {
    persistedMap.set('temp-cat', 'cat-real');
    invoke.mockResolvedValue({ data: { success: true }, error: null });
    const edit = op('edit', { transaction_id: 'tx-1', updates: { category_id: 'temp-cat' } });
    await mgr.syncOperation(edit, { tempIdMap: new Map(persistedMap), pendingTempIds: new Set() });
    expect(invoke.mock.calls[0][1].body.updates.category_id).toBe('cat-real');
    expect((edit.data.updates as Record<string, string>).category_id).toBe('temp-cat');
  });
});
