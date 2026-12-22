/**
 * Regressão (item 7): edição offline de série fixa sincroniza a SÉRIE inteira
 * numa chamada atômica (antes enfileirava só a principal, scope 'current').
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: 'user-1' } } })) },
    functions: { invoke: vi.fn() },
    rpc: (...a: unknown[]) => rpc(...a),
    from: vi.fn(),
  },
}));
vi.mock('@/lib/offlineQueue', () => ({
  offlineQueue: { getAll: vi.fn(), dequeue: vi.fn(), updateRetries: vi.fn(), markAsFailed: vi.fn(), updateData: vi.fn() },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

const { offlineSync } = await import('@/lib/offlineSync');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mgr = offlineSync as any;
const ctx = (map: Record<string, string> = {}) => ({ tempIdMap: new Map(Object.entries(map)), pendingTempIds: new Set<string>() });
const op = (data: Record<string, unknown>) => ({ id: 'op-1', type: 'edit_fixed_series', data, timestamp: 1, retries: 0, status: 'pending' });

describe('offlineSync — edit_fixed_series', () => {
  beforeEach(() => {
    rpc.mockReset();
    vi.spyOn(mgr, 'detectConflicts').mockResolvedValue(undefined);
  });

  it('chama atomic_edit_fixed_series uma única vez com a série e os campos', async () => {
    rpc.mockResolvedValue({ data: [{ success: true, updated_count: 12, error_message: null }], error: null });
    await mgr.syncOperation(op({ parent_id: 'p-1', updates: { amount: 1800, date: '2027-01-30' } }), ctx());
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('atomic_edit_fixed_series', {
      p_user_id: 'user-1', p_parent_id: 'p-1', p_updates: { amount: 1800, date: '2027-01-30' },
    });
  });

  it('falha do servidor (ex.: período fechado) é lançada: a operação fica na fila', async () => {
    rpc.mockResolvedValue({ data: [{ success: false, updated_count: 0, error_message: 'Lançamento de 2027-06-30 não pôde ser editado: Period is locked' }], error: null });
    await expect(mgr.syncOperation(op({ parent_id: 'p-1', updates: { amount: 1 } }), ctx())).rejects.toThrow('Period is locked');
  });

  it('erro de transporte é lançado', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'Failed to fetch' } });
    await expect(mgr.syncOperation(op({ parent_id: 'p-1', updates: { amount: 1 } }), ctx())).rejects.toThrow('Failed to fetch');
  });

  it('série criada offline e já sincronizada: parent_id temporário vira o real', async () => {
    rpc.mockResolvedValue({ data: [{ success: true, updated_count: 1, error_message: null }], error: null });
    await mgr.syncOperation(op({ parent_id: 'temp-99', updates: { amount: 5 } }), ctx({ 'temp-99': 'p-real' }));
    expect(rpc.mock.calls[0][1].p_parent_id).toBe('p-real');
  });

  it('sem parent_id: falha permanente, sem chamar o servidor', async () => {
    await expect(mgr.syncOperation(op({ updates: { amount: 1 } }), ctx())).rejects.toThrow('sem ID da série');
    expect(rpc).not.toHaveBeenCalled();
  });
});
