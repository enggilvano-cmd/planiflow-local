/**
 * Regressão (item 2): reenvios de criação não podem duplicar lançamentos.
 * A chave (client_id) é gerada uma vez, GRAVADA na fila antes do envio e
 * reutilizada em todas as tentativas.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const invoke = vi.fn();
const rpc = vi.fn();
const fromResult = { error: null as unknown };
const chain: Record<string, unknown> = {};
for (const m of ['update', 'delete', 'eq', 'insert', 'select']) {
  chain[m] = vi.fn(() => chain);
}
chain.then = (resolve: (v: unknown) => void) => resolve(fromResult);

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: 'user-1' } } })) },
    functions: { invoke: (...a: unknown[]) => invoke(...a) },
    rpc: (...a: unknown[]) => rpc(...a),
    from: vi.fn(() => chain),
  },
}));

const stored = new Map<string, Record<string, unknown>>();
const queue = {
  getAll: vi.fn(),
  dequeue: vi.fn(async () => {}),
  updateRetries: vi.fn(async () => {}),
  markAsFailed: vi.fn(async () => {}),
  updateData: vi.fn(async (id: string, data: Record<string, unknown>) => { stored.set(id, data); }),
};
vi.mock('@/lib/offlineQueue', () => ({ offlineQueue: queue }));
vi.mock('@/lib/offlineDatabase', () => ({
  offlineDatabase: { getCategories: vi.fn(async () => [{ name: 'Mercado', id: 'cat-1' }]) },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

const { offlineSync } = await import('@/lib/offlineSync');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mgr = offlineSync as any;
const newCtx = () => ({ tempIdMap: new Map<string, string>(), pendingTempIds: new Set<string>() });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const op = (type: string, data: Record<string, unknown>) => ({
  id: `op-${type}`, type, data, timestamp: Date.now(), retries: 0, status: 'pending',
});
/** Simula a próxima rodada de sync: a operação é relida da fila (com o que foi gravado) */
const reloaded = (o: ReturnType<typeof op>) => ({ ...o, data: { ...(stored.get(o.id) ?? o.data) } });

const netError = { message: 'Failed to send a request to the Edge Function', context: undefined };

describe('offlineSync — criações idempotentes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stored.clear();
    fromResult.error = null;
    vi.spyOn(mgr, 'detectConflicts').mockResolvedValue(undefined);
  });

  it.each([
    ['transaction', 'atomic-transaction', (b: Record<string, any>) => b.transaction.client_id],
    ['transfer', 'atomic-transfer', (b: Record<string, any>) => b.transfer.client_id],
    ['credit_payment', 'atomic-pay-bill', (b: Record<string, any>) => b.client_id],
    ['add_fixed_transaction', 'atomic-create-fixed', (b: Record<string, any>) => b.client_id],
  ])('%s: chave gravada ANTES do envio e reutilizada no retry', async (type, fn, pick) => {
    const first = op(type, { description: 'x', amount: 5, date: '2026-12-01', account_id: 'a' });
    const order: string[] = [];
    queue.updateData.mockImplementationOnce(async (id: string, data: Record<string, unknown>) => {
      order.push('persist'); stored.set(id, data);
    });
    invoke.mockImplementationOnce(async () => { order.push('send'); return { data: null, error: netError }; });

    await expect(mgr.syncOperation(first, newCtx())).rejects.toThrow();
    expect(order).toEqual(['persist', 'send']);
    expect(invoke.mock.calls[0][0]).toBe(fn);
    const key1 = pick(invoke.mock.calls[0][1].body);
    expect(key1).toMatch(UUID_RE);

    invoke.mockResolvedValueOnce({ data: { success: true, replayed: true, transaction: { id: 'real' } }, error: null });
    await mgr.syncOperation(reloaded(first), newCtx());
    expect(pick(invoke.mock.calls[1][1].body)).toBe(key1);
    expect(queue.updateData).toHaveBeenCalledTimes(1); // não gerou chave nova
  });

  it('transaction: reaproveita client_id vindo da tentativa online (fallback)', async () => {
    invoke.mockResolvedValue({ data: { success: true, transaction: { id: 'r' } }, error: null });
    const key = '0b6f8a52-3c1e-4d5a-9f7e-2a1b3c4d5e6f';
    await mgr.syncOperation(op('transaction', { client_id: key, description: 'x' }), newCtx());
    expect(invoke.mock.calls[0][1].body.transaction.client_id).toBe(key);
    expect(queue.updateData).not.toHaveBeenCalled();
  });

  it('add_installments: uma chave por parcela, estável entre tentativas, via RPC _idem', async () => {
    const txs = [1, 2, 3].map((n) => ({ description: `P${n}`, amount: 10, date: '2026-12-01', type: 'expense', account_id: 'a', status: 'pending' }));
    const first = op('add_installments', { transactions: txs, total_installments: 3 });
    rpc
      .mockResolvedValueOnce({ data: [{ success: true, transaction_id: 't1' }], error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'timeout' } });

    await expect(mgr.syncOperation(first, newCtx())).rejects.toThrow();
    const keys = rpc.mock.calls.map((c) => c[1].p_client_id);
    expect(rpc.mock.calls[0][0]).toBe('atomic_create_transaction_idem');
    expect(new Set(keys).size).toBe(2);

    rpc.mockReset();
    rpc.mockResolvedValue({ data: [{ success: true, transaction_id: 'tN' }], error: null });
    await mgr.syncOperation(reloaded(first), newCtx());
    // retoma da parcela 2 (created_ids) e com a MESMA chave da tentativa anterior
    expect(rpc.mock.calls[0][1].p_client_id).toBe(keys[1]);
  });

  it('add_installments: cai para a RPC antiga se a migração não foi aplicada (PGRST202)', async () => {
    const first = op('add_installments', {
      transactions: [{ description: 'P1', amount: 10, date: '2026-12-01', type: 'expense', account_id: 'a', status: 'pending' }],
      total_installments: 1,
    });
    rpc
      .mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'not found' } })
      .mockResolvedValueOnce({ data: [{ success: true, transaction_id: 't1' }], error: null });
    await mgr.syncOperation(first, newCtx());
    expect(rpc.mock.calls[1][0]).toBe('atomic_create_transaction');
    expect(rpc.mock.calls[1][1].p_client_id).toBeUndefined();
  });

  it('import_transactions: servidor idempotente + falha parcial => relança para tentar de novo', async () => {
    const rows = [{ description: 'A', amount: 1, date: '2026-12-01', type: 'expense', account_id: 'a' },
                  { description: 'B', amount: 2, date: '2026-12-01', type: 'expense', account_id: 'a' }];
    invoke
      .mockResolvedValueOnce({ data: { success: true, replayed: false, transaction: { id: 't1' } }, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'boom' } });
    await expect(mgr.syncOperation(op('import_transactions', { transactions: rows }), newCtx()))
      .rejects.toThrow('serão tentadas de novo');
    const [k1, k2] = invoke.mock.calls.map((c) => c[1].body.client_id);
    expect(k1).toMatch(UUID_RE);
    expect(k1).not.toBe(k2);
  });

  it('import_transactions: servidor antigo (sem `replayed`) + falha parcial => NÃO relança (evita duplicar)', async () => {
    const rows = [{ description: 'A', amount: 1, date: '2026-12-01', type: 'expense', account_id: 'a' },
                  { description: 'B', amount: 2, date: '2026-12-01', type: 'expense', account_id: 'a' }];
    invoke
      .mockResolvedValueOnce({ data: { success: true, transaction: { id: 't1' } }, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'boom' } });
    await expect(mgr.syncOperation(op('import_transactions', { transactions: rows }), newCtx())).resolves.toBeUndefined();
  });
});

describe('offlineSync — normalização de payloads antigos', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(mgr, 'detectConflicts').mockResolvedValue(undefined);
  });

  it('delete com `transaction_id` + `scope` (tela de fixas / estorno) chega à RPC', async () => {
    rpc.mockResolvedValue({ data: [{ success: true, deleted_count: 12 }], error: null });
    await mgr.syncOperation(op('delete', { transaction_id: 'tx-9', scope: 'all' }), newCtx());
    expect(rpc).toHaveBeenCalledWith('atomic_delete_transaction',
      { p_user_id: 'user-1', p_transaction_id: 'tx-9', p_scope: 'all' });
  });

  it('delete sem nenhum ID falha em vez de virar "not found" silencioso', async () => {
    await expect(mgr.syncOperation(op('delete', { scope: 'current' }), newCtx())).rejects.toThrow('sem ID');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('edit com `id` é enviado como `transaction_id`', async () => {
    invoke.mockResolvedValue({ data: { success: true }, error: null });
    await mgr.syncOperation(op('edit', { id: 'tx-1', updates: { amount: 3 }, scope: 'current' }), newCtx());
    expect(invoke.mock.calls[0][1].body.transaction_id).toBe('tx-1');
  });

  it('add_fixed_transaction antigo com `start_date` é enviado com `date`', async () => {
    invoke.mockResolvedValue({ data: { success: true, replayed: false }, error: null });
    await mgr.syncOperation(op('add_fixed_transaction', { description: 'Aluguel', amount: 1, start_date: '2026-12-05', type: 'expense', account_id: 'a' }), newCtx());
    expect(invoke.mock.calls[0][1].body.date).toBe('2026-12-05');
  });
});

describe('offlineQueue — ID da operação', () => {
  it('operações idênticas sem client_id recebem IDs diferentes (não são descartadas)', async () => {
    const { offlineQueue: realQueue } = await vi.importActual<typeof import('@/lib/offlineQueue')>('@/lib/offlineQueue');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const gen = (realQueue as any).generateOperationId.bind(realQueue);
    const same = { type: 'transfer', data: { from_account_id: 'a', to_account_id: 'b', amount: 5, date: '2026-12-01' } };
    expect(gen(same)).not.toBe(gen(same));
    const keyed = { type: 'transfer', data: { ...same.data, client_id: 'k-1' } };
    expect(gen(keyed)).toBe(gen(keyed));
    expect(gen(keyed)).toBe('transfer-k-1');
  });
});
