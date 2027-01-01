/**
 * Gravações do Planejamento: caminho online (funções atômicas) e offline
 * (cópia local + fila), e o que conta como "sem conexão".
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

type DbResult = { data?: unknown; error?: unknown; count?: number | null };
const tableResults: DbResult[] = [];
const tableCalls: [string, unknown[]][][] = [];
function builder(): Record<string, unknown> {
  const ops: [string, unknown[]][] = [];
  tableCalls.push(ops);
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'in', 'or', 'order', 'range', 'maybeSingle']) {
    b[m] = (...args: unknown[]) => { ops.push([m, args]); return b; };
  }
  b.then = (resolve: (v: unknown) => void) => resolve(tableResults.shift() ?? { data: [], error: null, count: 0 });
  return b;
}

const rpc = vi.fn();
const invoke = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: (...a: unknown[]) => rpc(...a), functions: { invoke: (...a: unknown[]) => invoke(...a) }, from: () => builder() },
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Op = { type: string; data: Record<string, any> };
const queue = {
  enqueue: vi.fn(async (_op: Op) => {}),
  getAll: vi.fn(async (): Promise<(Op & { id: string; status: string })[]> => []),
  updateData: vi.fn(async (_id: string, _data: Record<string, unknown>) => {}),
};
vi.mock('@/lib/offlineQueue', () => ({ offlineQueue: queue }));
const db = {
  saveTransactions: vi.fn(async (_rows: Record<string, unknown>[]) => {}),
  deleteFixedSeries: vi.fn(async (_id: string, _userId: string) => {}),
  getCategories: vi.fn(async () => [{ id: 'c1', name: 'Moradia', color: '#111' }]),
  getAccounts: vi.fn(async () => [{ id: 'a1', name: 'Inter' }]),
};
vi.mock('@/lib/offlineDatabase', () => ({ offlineDatabase: db }));
const genNext = vi.fn(async (..._args: unknown[]) => 12);
vi.mock('@/lib/fixedGeneration', () => ({ generateNext12Months: (...a: unknown[]) => genNext(...a) }));

const svc = await import('@/lib/fixed/fixedSeriesService');

const input = { description: 'Aluguel', amount: -1500, type: 'expense' as const, category_id: 'c1', account_id: 'a1', date: '2026-12-05', is_provision: true };
const netError = { message: 'Failed to send a request to the Edge Function' };

beforeEach(() => {
  vi.clearAllMocks();
  tableResults.length = 0;
  tableCalls.length = 0;
});

describe('o que é "sem conexão"', () => {
  it('rede/timeout sim; erro devolvido pelo servidor não', () => {
    expect(svc.isOfflineFailure(netError)).toBe(true);
    expect(svc.isOfflineFailure(new Error('TypeError: Failed to fetch'))).toBe(true);
    expect(svc.isOfflineFailure(new Error('Load failed'))).toBe(true);
    expect(svc.isOfflineFailure({ name: 'FunctionsHttpError', message: 'Edge Function returned a non-2xx status code' })).toBe(false);
    expect(svc.isOfflineFailure(new Error('Account not found'))).toBe(false);
  });
});

describe('criar série', () => {
  it('online: RPC idempotente e cache atualizado', async () => {
    rpc.mockResolvedValue({ data: [{ success: true, created_count: 13 }], error: null });
    const out = await svc.createFixedSeries('u1', input, true);
    expect(out).toEqual({ mode: 'online', createdCount: 13 });
    expect(rpc.mock.calls[0][0]).toBe('atomic_create_fixed_transaction_idem');
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_user_id: 'u1', p_amount: -1500, p_category_id: 'c1', p_is_provision: true, p_status: 'pending' });
    expect(typeof rpc.mock.calls[0][1].p_client_id).toBe('string');
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('dia 31 criado em fevereiro: acerta o dia da série depois de criar', async () => {
    rpc.mockResolvedValue({ data: [{ success: true, created_count: 12, parent_id: 'p9' }], error: null });
    await svc.createFixedSeries('u1', { ...input, date: '2027-02-28', day_of_month: 31 }, true);
    expect(rpc.mock.calls[1]).toEqual(['atomic_edit_fixed_series', { p_user_id: 'u1', p_parent_id: 'p9', p_updates: { day_of_month: 31 } }]);
  });

  it('dia que cabe no mês: nenhuma chamada extra', async () => {
    rpc.mockResolvedValue({ data: [{ success: true, created_count: 12, parent_id: 'p9' }], error: null });
    await svc.createFixedSeries('u1', { ...input, day_of_month: 5 }, true);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('falha só no acerto do dia: avisa, sem parecer que nada foi criado', async () => {
    rpc.mockResolvedValueOnce({ data: [{ success: true, created_count: 12, parent_id: 'p9' }], error: null })
      .mockResolvedValueOnce({ data: [{ success: false, error_message: 'x' }], error: null });
    expect(await svc.createFixedSeries('u1', { ...input, date: '2027-02-28', day_of_month: 31 }, true))
      .toEqual({ mode: 'online', createdCount: 12, dayNotAdjusted: true });
  });

  it('cai para a RPC antiga se o servidor não tem a versão idempotente', async () => {
    rpc
      .mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } })
      .mockResolvedValueOnce({ data: [{ success: true, created_count: 1 }], error: null });
    await svc.createFixedSeries('u1', input, true);
    expect(rpc.mock.calls[1][0]).toBe('atomic_create_fixed_transaction');
    expect(rpc.mock.calls[1][1].p_client_id).toBeUndefined();
  });

  it('offline: cópia local com nomes e fila com a MESMA chave da tentativa', async () => {
    rpc.mockRejectedValue(netError);
    const out = await svc.createFixedSeries('u1', input, true);
    expect(out).toEqual({ mode: 'offline' });
    const key = rpc.mock.calls[0][1].p_client_id;
    const queued = queue.enqueue.mock.calls[0][0];
    expect(queued.type).toBe('add_fixed_transaction');
    expect(queued.data).toMatchObject({ client_id: key, date: '2026-12-05', is_provision: true, status: 'pending' });
    expect(queued.data.id).toMatch(/^temp-/);
    const local = db.saveTransactions.mock.calls[0][0][0];
    expect(local).toMatchObject({ is_fixed: true, category: { name: 'Moradia' }, account: { name: 'Inter' }, id: queued.data.id });
  });

  it('erro do servidor não vai para a fila', async () => {
    rpc.mockResolvedValue({ data: [{ success: false, error_message: 'Account not found' }], error: null });
    await expect(svc.createFixedSeries('u1', input, true)).rejects.toThrow('Account not found');
    expect(queue.enqueue).not.toHaveBeenCalled();
    expect(svc.createErrorMessage(new Error('Account not found'))).toBe('A conta selecionada não existe ou não pertence a você.');
  });
});

describe('editar série', () => {
  it('online: uma chamada atômica com as alterações', async () => {
    rpc.mockResolvedValue({ data: [{ success: true }], error: null });
    expect(await svc.editFixedSeries('u1', 'p1', { amount: -1600 }, true)).toEqual({ mode: 'online' });
    expect(rpc).toHaveBeenCalledWith('atomic_edit_fixed_series', { p_user_id: 'u1', p_parent_id: 'p1', p_updates: { amount: -1600 } });
  });

  it('falha do servidor relança (quem chama desfaz a alteração local)', async () => {
    rpc.mockResolvedValue({ data: [{ success: false, error_message: 'Série não encontrada' }], error: null });
    await expect(svc.editFixedSeries('u1', 'p1', { amount: 1 }, true)).rejects.toThrow('Série não encontrada');
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('offline: enfileira a edição da série inteira', async () => {
    await svc.editFixedSeries('u1', 'p1', { amount: 1 }, false);
    expect(queue.enqueue).toHaveBeenCalledWith({ type: 'edit_fixed_series', data: { parent_id: 'p1', updates: { amount: 1 } } });
  });

  it('criada offline e não sincronizada: altera a própria criação pendente', async () => {
    queue.getAll.mockResolvedValueOnce([{ id: 'q1', type: 'add_fixed_transaction', status: 'pending', data: { id: 'temp-1', amount: 1 } }]);
    await svc.editFixedSeries('u1', 'temp-1', { amount: 9 }, true);
    expect(queue.updateData).toHaveBeenCalledWith('q1', { id: 'temp-1', amount: 9 });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('excluir série', () => {
  it('online: Edge Function com scope all e informa se ficaram concluídas', async () => {
    invoke.mockResolvedValue({ data: { success: true }, error: null });
    tableResults.push({ data: null, error: null, count: 2 });
    expect(await svc.deleteFixedSeries('u1', 'p1', true)).toEqual({ mode: 'online', keptCompleted: true });
    expect(invoke).toHaveBeenCalledWith('atomic-delete-transaction', { body: { transaction_id: 'p1', scope: 'all' } });
    expect(db.deleteFixedSeries).toHaveBeenCalledWith('p1', 'u1');
  });

  it('success=false é erro (antes passava como removida)', async () => {
    invoke.mockResolvedValue({ data: { success: false, error: 'Unauthorized' }, error: null });
    await expect(svc.deleteFixedSeries('u1', 'p1', true)).rejects.toThrow('Unauthorized');
    expect(db.deleteFixedSeries).not.toHaveBeenCalled();
  });

  it('erro HTTP do servidor NÃO vira exclusão offline (antes virava)', async () => {
    invoke.mockResolvedValue({ data: null, error: { name: 'FunctionsHttpError', message: 'Edge Function returned a non-2xx status code' } });
    await expect(svc.deleteFixedSeries('u1', 'p1', true)).rejects.toBeTruthy();
    expect(queue.enqueue).not.toHaveBeenCalled();
    expect(db.deleteFixedSeries).not.toHaveBeenCalled();
  });

  it('sem conexão: remove local e enfileira', async () => {
    invoke.mockRejectedValue(netError);
    expect(await svc.deleteFixedSeries('u1', 'p1', true)).toEqual({ mode: 'offline' });
    expect(queue.enqueue).toHaveBeenCalledWith({ type: 'delete', data: { id: 'p1', scope: 'all' } });
  });
});

describe('gerar meses e exportar', () => {
  it('temporário não gera; sincronizado chama a geração do botão', async () => {
    expect(await svc.generateMoreMonths('u1', 'temp-9')).toEqual({ status: 'not_synced' });
    tableResults.push({ data: { id: 'p1' }, error: null }, { data: [], error: null });
    expect(await svc.generateMoreMonths('u1', 'p1')).toEqual({ status: 'generated' });
    expect(genNext).toHaveBeenCalledWith({ id: 'p1' }, 'u1');
  });

  it('conta pendentes por série em páginas de 1.000', async () => {
    const page1 = Array.from({ length: 1000 }, (_, i) => ({ parent_transaction_id: i % 2 ? 's1' : 's2' }));
    tableResults.push({ data: page1, error: null }, { data: [{ parent_transaction_id: 's1' }], error: null });
    const counts = await svc.countPendingChildren(['s1', 's2']);
    expect(counts.get('s1')).toBe(501);
    expect(counts.get('s2')).toBe(500);
    expect(tableCalls).toHaveLength(2);
    expect(tableCalls[1].find(([m]) => m === 'range')?.[1]).toEqual([1000, 1999]);
  });
});
