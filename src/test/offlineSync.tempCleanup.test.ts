/**
 * Regressão (item 4): a sincronização remove a cópia temporária local quando
 * a versão real é criada, e varre órfãs ao fim de cada rodada.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: 'user-1' } } })) },
    functions: { invoke: (...a: unknown[]) => invoke(...a) },
    rpc: vi.fn(),
    from: vi.fn(),
  },
}));

const db = {
  getTempIdMap: vi.fn(async () => new Map<string, string>()),
  saveTempIdMapping: vi.fn(async () => {}),
  deleteLocalRecord: vi.fn(async () => {}),
  purgeTempRecords: vi.fn(async () => [] as string[]),
};
vi.mock('@/lib/offlineDatabase', () => ({ offlineDatabase: db }));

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

const op = (type: string, data: Record<string, unknown>, id = `op-${type}`) => ({
  id, type, data, timestamp: 1, retries: 0, status: 'pending',
});

describe('offlineSync — limpeza de cópias temporárias', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // descarta respostas "Once" que sobraram de um teste anterior
    invoke.mockReset();
    queue.getAll.mockReset();
    vi.spyOn(mgr, 'detectConflicts').mockResolvedValue(undefined);
    vi.spyOn(mgr, 'syncDataFromServer').mockResolvedValue(undefined);
  });

  it('criação sincronizada: remove a cópia temporária local', async () => {
    invoke.mockResolvedValue({ data: { success: true, transaction: { id: 'tx-real' } }, error: null });
    queue.getAll.mockResolvedValueOnce([op('transaction', { id: 'temp-111', description: 'x', amount: 1 })]).mockResolvedValue([]);
    await mgr.performSync();
    expect(db.saveTempIdMapping).toHaveBeenCalledWith('temp-111', 'tx-real');
    expect(db.deleteLocalRecord).toHaveBeenCalledWith('temp-111');
  });

  it('criação que falhou: a cópia local fica (o usuário ainda precisa vê-la)', async () => {
    invoke.mockResolvedValue({ data: null, error: { message: 'Failed to fetch' } });
    const create = op('transaction', { id: 'temp-222', description: 'x', amount: 1 });
    queue.getAll.mockResolvedValueOnce([create]).mockResolvedValueOnce([create]);
    await mgr.performSync();
    expect(db.deleteLocalRecord).not.toHaveBeenCalled();
    // a varredura recebe o temp ainda na fila como "manter"
    expect(db.purgeTempRecords).toHaveBeenCalledWith(new Set(['temp-222']), 120000);
  });

  it('transação fixa sincronizada: remove a cópia temporária da tela de fixas', async () => {
    invoke.mockResolvedValue({ data: { success: true, replayed: false, parent_id: 'p1' }, error: null });
    queue.getAll.mockResolvedValueOnce([
      op('add_fixed_transaction', { id: 'temp-333', description: 'Aluguel', amount: 1, date: '2026-12-05', type: 'expense', account_id: 'a' }),
    ]).mockResolvedValue([]);
    await mgr.performSync();
    expect(invoke.mock.calls[0][1].body.id).toBeUndefined(); // o ID temporário não vai ao servidor
    expect(db.deleteLocalRecord).toHaveBeenCalledWith('temp-333');
  });

  it('varredura roda mesmo com a fila vazia (limpa o que acumulou antes da correção)', async () => {
    queue.getAll.mockResolvedValue([]);
    await mgr.performSync();
    expect(db.purgeTempRecords).toHaveBeenCalledWith(new Set(), 120000);
  });

  it('falha ao limpar não derruba a sincronização (operação já gravada no servidor)', async () => {
    invoke.mockResolvedValue({ data: { success: true, transaction: { id: 'tx-real' } }, error: null });
    db.deleteLocalRecord.mockRejectedValueOnce(new Error('quota'));
    const create = op('transaction', { id: 'temp-444', description: 'x', amount: 1 });
    queue.getAll.mockResolvedValueOnce([create]).mockResolvedValue([]);
    await mgr.performSync();
    expect(queue.dequeue).toHaveBeenCalledWith(create.id);
  });
});
