/**
 * Regressão: "Substituir" na importação de contas excluía a conta, e o banco
 * apagava em cascata todos os lançamentos dela.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

type Call = [string, string, ...unknown[]];
const calls: Call[] = [];
let updateResult: { data: unknown; error: unknown } = { data: [{ id: 'acc-1' }], error: null };
let online = true;

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: (table: string) => {
      let op = '';
      const b: Record<string, unknown> = {};
      for (const m of ['insert', 'update', 'delete', 'select', 'eq', 'in']) {
        b[m] = (...args: unknown[]) => {
          if (['insert', 'update', 'delete'].includes(m)) {op = m;}
          calls.push([table, m, ...args]);
          return b;
        };
      }
      b.then = (resolve: (v: unknown) => void) => resolve(op === 'update' ? updateResult : { data: [], error: null });
      return b;
    },
  },
}));
const enqueue = vi.fn(async (..._a: unknown[]) => {});
vi.mock('@/lib/offlineQueue', () => ({ offlineQueue: { enqueue: (...a: unknown[]) => enqueue(...a) } }));
vi.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => online }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'user-1' } }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/useQueryInvalidation', () => ({
  useQueryInvalidation: () => ({ invalidateAccounts: vi.fn(async () => {}), invalidateTransactions: vi.fn(async () => {}), helper: {} }),
}));

const { useAccountHandlers } = await import('@/hooks/useAccountHandlers');
const update = { id: 'acc-1', name: 'Conta A', type: 'checking' as const, color: '#3B82F6' };
const nova = { name: 'Conta B', type: 'checking' as const, color: '#3B82F6', balance: 10 };

describe('useAccountHandlers.handleImportAccounts: Substituir', () => {
  beforeEach(() => {
    calls.length = 0;
    enqueue.mockClear();
    online = true;
    updateResult = { data: [{ id: 'acc-1' }], error: null };
  });

  it('online: atualiza a conta do usuário e não exclui nem insere nada', async () => {
    const { result } = renderHook(() => useAccountHandlers());
    await act(() => result.current.handleImportAccounts([], [update]));
    expect(calls).toContainEqual(['accounts', 'update', { name: 'Conta A', type: 'checking', color: '#3B82F6' }]);
    expect(calls).toContainEqual(['accounts', 'eq', 'id', 'acc-1']);
    expect(calls).toContainEqual(['accounts', 'eq', 'user_id', 'user-1']);
    expect(calls.some(([, m]) => m === 'delete' || m === 'insert')).toBe(false);
  });

  it('conta que não existe mais: falha antes de criar as novas', async () => {
    updateResult = { data: [], error: null };
    const { result } = renderHook(() => useAccountHandlers());
    await act(async () => {
      await expect(result.current.handleImportAccounts([nova], [update])).rejects.toThrow('não existe mais');
    });
    expect(calls.some(([, m]) => m === 'insert')).toBe(false);
  });

  it('offline: a fila leva as atualizações, não exclusões', async () => {
    online = false;
    const { result } = renderHook(() => useAccountHandlers());
    await act(() => result.current.handleImportAccounts([nova], [update]));
    expect(enqueue).toHaveBeenCalledWith({ type: 'import_accounts', data: { accounts: [nova], updates: [update] } });
  });
});
