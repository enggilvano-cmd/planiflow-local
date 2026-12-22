/**
 * Regressão (item 12): a sincronização paginava ordenando SÓ por data. No
 * servidor, 3.187 de 3.290 lançamentos empatam na data (até 50 no mesmo dia):
 * entre páginas de 1.000, linhas podiam ser puladas ou repetidas.
 */
import { describe, it, expect, vi } from 'vitest';

const orders: Array<[string, unknown]> = [];
vi.mock('@/integrations/supabase/client', () => {
  const chain = (): Record<string, unknown> => {
    const c: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'gte', 'is']) {c[m] = vi.fn(() => c);}
    c.order = vi.fn((col: string, opts: unknown) => { orders.push([col, opts]); return c; });
    c.range = vi.fn(async () => ({ data: [], error: null }));
    c.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
    return c;
  };
  return {
    supabase: {
      auth: { getUser: vi.fn(async () => ({ data: { user: { id: 'u1' } } })) },
      from: vi.fn(() => chain()),
    },
  };
});
vi.mock('@/lib/offlineDatabase', () => ({
  offlineDatabase: {
    syncTransactions: vi.fn(async () => {}), syncFixedTransactions: vi.fn(async () => {}),
    syncAccounts: vi.fn(async () => {}), syncCategories: vi.fn(async () => {}), setLastSync: vi.fn(async () => {}),
  },
}));

const { offlineSync } = await import('@/lib/offlineSync');

describe('syncDataFromServer — paginação estável', () => {
  it('ordena por data E por id (desempate único) antes de paginar', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    await offlineSync.syncDataFromServer();
    const cols = orders.map(([c]) => c);
    expect(cols).toEqual(expect.arrayContaining(['date', 'id']));
    expect(cols.indexOf('id')).toBeGreaterThan(cols.indexOf('date'));
  });
});
