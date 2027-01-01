/**
 * Regressão: "Substituir" na importação de categorias excluía a categoria, e o banco
 * deixava os lançamentos antigos sem categoria.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

type Call = [string, string, ...unknown[]];
const calls: Call[] = [];
let updateResult: { data: unknown; error: unknown } = { data: [{ id: 'cat-1' }], error: null };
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
vi.mock('@tanstack/react-query', async (original) => ({ ...(await original<object>()), useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));

const { useOfflineCategoryMutations } = await import('@/hooks/useOfflineCategoryMutations');
const update = { id: 'cat-1', name: 'Mercado', type: 'expense' as const, color: '#3B82F6' };
const nova = { name: 'Lazer', type: 'expense' as const, color: '#3B82F6' };

describe('useOfflineCategoryMutations.handleImportCategories: Substituir', () => {
  beforeEach(() => {
    calls.length = 0;
    enqueue.mockClear();
    online = true;
    updateResult = { data: [{ id: 'cat-1' }], error: null };
  });

  it('online: atualiza a categoria do usuário e não exclui nem insere nada', async () => {
    const { result } = renderHook(() => useOfflineCategoryMutations());
    await act(async () => { await result.current.handleImportCategories([], [update]); });
    expect(calls).toContainEqual(['categories', 'update', { name: 'Mercado', type: 'expense', color: '#3B82F6' }]);
    expect(calls).toContainEqual(['categories', 'eq', 'id', 'cat-1']);
    expect(calls).toContainEqual(['categories', 'eq', 'user_id', 'user-1']);
    expect(calls.some(([, m]) => m === 'delete' || m === 'insert')).toBe(false);
  });

  it('categoria que não existe mais: falha antes de criar as novas', async () => {
    updateResult = { data: [], error: null };
    const { result } = renderHook(() => useOfflineCategoryMutations());
    await act(async () => {
      await expect(result.current.handleImportCategories([nova], [update])).rejects.toThrow('não existe mais');
    });
    expect(calls.some(([, m]) => m === 'insert')).toBe(false);
  });

  it('offline: a fila leva as atualizações, não exclusões', async () => {
    online = false;
    const { result } = renderHook(() => useOfflineCategoryMutations());
    await act(async () => { await result.current.handleImportCategories([nova], [update]); });
    expect(enqueue).toHaveBeenCalledWith({ type: 'import_categories', data: { categories: [nova], updates: [update] } });
  });
});
