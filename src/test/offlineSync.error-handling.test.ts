/**
 * Regressão: o supabase-js devolve `{ error }` em vez de lançar exceção.
 * Antes, várias operações da fila offline ignoravam esse retorno, eram tratadas
 * como sucesso e saíam da fila — a alteração do usuário se perdia em silêncio.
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
const newCtx = () => ({ tempIdMap: new Map<string, string>(), pendingTempIds: new Set<string>() });

const op = (type: string, data: Record<string, unknown>) => ({
  id: `op-${type}`, type, data, timestamp: Date.now(), retries: 0, status: 'pending',
});

const httpError = (body: unknown) => ({
  message: 'Edge Function returned a non-2xx status code',
  context: { json: async () => body },
});

describe('offlineSync — erros do servidor não podem ser tratados como sucesso', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fromResult.error = null;
    vi.spyOn(mgr, 'detectConflicts').mockResolvedValue(undefined);
    vi.spyOn(mgr, 'syncDataFromServer').mockResolvedValue(undefined);
  });

  it.each([
    ['edit', { id: '11111111-1111-1111-1111-111111111111', updates: { amount: 10 } }],
    ['transfer', { from_account_id: 'a', to_account_id: 'b', amount: 5 }],
    ['credit_payment', { account_id: 'a', amount: 5 }],
    ['add_fixed_transaction', { description: 'x', amount: 5 }],
  ])('%s: erro HTTP da Edge Function é lançado com a mensagem do servidor', async (type, data) => {
    invoke.mockResolvedValue({ data: null, error: httpError({ error: 'Saldo insuficiente' }) });
    await expect(mgr.syncOperation(op(type, data), newCtx())).rejects.toThrow('Saldo insuficiente');
  });

  it('edit: success=false no corpo também é falha', async () => {
    invoke.mockResolvedValue({ data: { success: false, error: 'Version mismatch' }, error: null });
    await expect(
      mgr.syncOperation(op('edit', { id: 'real-id', updates: {} }), newCtx())
    ).rejects.toThrow('Version mismatch');
  });

  it.each(['edit_account', 'delete_account', 'edit_category', 'delete_category'])(
    '%s: erro do PostgREST é lançado',
    async (type) => {
      fromResult.error = { message: 'violates foreign key constraint' };
      await expect(
        mgr.syncOperation(op(type, { account_id: 'acc-1', category_id: 'cat-1', updates: {} }), newCtx())
      ).rejects.toThrow('foreign key');
    }
  );

  it('delete: falha da RPC (success=false) é lançada', async () => {
    rpc.mockResolvedValue({ data: [{ success: false, deleted_count: 0, message: 'Unauthorized access' }], error: null });
    await expect(mgr.syncOperation(op('delete', { id: 'tx-1' }), newCtx())).rejects.toThrow('Unauthorized');
  });

  it('delete: "Transaction not found" continua sendo sucesso idempotente', async () => {
    rpc.mockResolvedValue({ data: [{ success: false, deleted_count: 0, message: 'Transaction not found' }], error: null });
    await expect(mgr.syncOperation(op('delete', { id: 'tx-1' }), newCtx())).resolves.toBeUndefined();
  });

  it('caminho feliz: edit bem-sucedido resolve', async () => {
    invoke.mockResolvedValue({ data: { success: true }, error: null });
    await expect(mgr.syncOperation(op('edit', { id: 'real-id', updates: {} }), newCtx())).resolves.toBeUndefined();
  });

  it('performSync: operação que falhou NÃO sai da fila e tem retries incrementado', async () => {
    const failing = op('edit', { id: 'real-id', updates: {} });
    queue.getAll.mockResolvedValue([failing]);
    invoke.mockResolvedValue({ data: null, error: httpError({ error: 'boom' }) });

    await mgr.performSync();

    expect(queue.dequeue).not.toHaveBeenCalled();
    expect(queue.updateRetries).toHaveBeenCalledWith(failing.id, 1);
  });
});
