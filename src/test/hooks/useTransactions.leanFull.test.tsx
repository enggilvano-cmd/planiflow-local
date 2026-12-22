/**
 * Item 8, fase 2: a carga completa (pageSize null) vem sem junções e as relações
 * são montadas no aparelho; listas paginadas continuam com junções.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const selects: string[] = [];
const rows = [
  { id: 't1', description: 'Mercado', amount: -50, date: '2026-12-10', type: 'expense', status: 'completed', category_id: 'c1', account_id: 'a1', to_account_id: null },
  { id: 't2', description: 'Transf', amount: -20, date: '2026-12-11', type: 'transfer', status: 'completed', category_id: null, account_id: 'a1', to_account_id: 'a2' },
];
vi.mock('@/integrations/supabase/client', () => {
  const make = () => {
    const c: Record<string, unknown> = {};
    for (const m of ['eq', 'or', 'neq', 'gte', 'lte', 'order', 'ilike', 'in', 'is', 'not']) {c[m] = vi.fn(() => c);}
    c.range = vi.fn(async () => ({ data: rows, error: null }));
    c.then = (resolve: (v: unknown) => void) => resolve({ data: rows, error: null, count: rows.length });
    return c;
  };
  return {
    supabase: {
      from: vi.fn(() => ({ select: vi.fn((s: string) => { selects.push(s); return make(); }) })),
      functions: { invoke: vi.fn() },
      rpc: vi.fn(),
    },
  };
});
vi.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => true }));
const lists = {
  accounts: [{ id: 'a1', name: 'Nubank', type: 'checking', color: '#111' }, { id: 'a2', name: 'Poupança', type: 'savings', color: '#222' }],
  categories: [{ id: 'c1', name: 'Alimentação', type: 'expense', color: '#333' }],
};
vi.mock('@/hooks/queries/useAccounts', () => ({ useAccounts: () => ({ accounts: lists.accounts }) }));
vi.mock('@/hooks/useCategories', () => ({ useCategories: () => ({ categories: lists.categories }) }));

const { useTransactions, hydrateRelations } = await import('@/hooks/queries/useTransactions');

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
);

describe('useTransactions — carga completa enxuta', () => {
  beforeEach(() => { selects.length = 0; });

  it('pageSize null: consulta SEM junções e as telas recebem categoria/conta montadas', async () => {
    const { result } = renderHook(() => useTransactions({ pageSize: null }), { wrapper });
    await waitFor(() => expect(result.current.transactions.length).toBe(2));

    const listSelect = selects.find((s) => s.includes('description'))!;
    expect(listSelect).not.toMatch(/categories:|to_accounts:|linked_transactions:/);

    const [t1, t2] = result.current.transactions as unknown as Array<Record<string, { name?: string } | undefined>>;
    expect(t1.category?.name).toBe('Alimentação');
    expect(t1.account?.name).toBe('Nubank');
    expect(t2.to_account?.name).toBe('Poupança');
  });

  it('lista paginada continua COM junções (inclui linked_transactions)', async () => {
    const { result } = renderHook(() => useTransactions({ pageSize: 50 }), { wrapper });
    await waitFor(() => expect(result.current.transactions.length).toBe(2));
    const listSelect = selects.find((s) => s.includes('description'))!;
    expect(listSelect).toMatch(/categories:category_id/);
    expect(listSelect).toMatch(/linked_transactions:linked_transaction_id/);
  });

  it('filtro por tipo de conta na carga completa mantém só o join mínimo de filtro', async () => {
    renderHook(() => useTransactions({ pageSize: null, accountType: 'credit' }), { wrapper });
    await waitFor(() => expect(selects.some((s) => s.includes('description'))).toBe(true));
    const listSelect = selects.find((s) => s.includes('description'))!;
    expect(listSelect).toMatch(/accounts:account_id!inner\(type\)/);
    expect(listSelect).not.toMatch(/categories:/);
  });
});

describe('hydrateRelations', () => {
  const accounts = [{ id: 'a1', name: 'Nubank', type: 'checking', color: '#1' }];
  const categories = [{ id: 'c1', name: 'Lazer', type: 'expense', color: '#2' }];

  it('preenche só o que veio vazio; linhas que já têm relações ficam iguais (mesma referência)', () => {
    const ready = [{ id: 'x', account_id: 'a1', account: { id: 'a1', name: 'Já veio' } }];
    expect(hydrateRelations(ready, accounts, categories)).toBe(ready);
  });

  it('conta renomeada aparece com o nome novo sem rebaixar transações', () => {
    const lean = [{ id: 'x', account_id: 'a1', category_id: 'c1' }];
    const before = hydrateRelations(lean, accounts, categories) as Array<{ account?: { name: string } }>;
    const after = hydrateRelations(lean, [{ ...accounts[0], name: 'Nubank PJ' }], categories) as Array<{ account?: { name: string } }>;
    expect(before[0].account?.name).toBe('Nubank');
    expect(after[0].account?.name).toBe('Nubank PJ');
  });

  it('referência inexistente fica vazia (sem quebrar)', () => {
    const r = hydrateRelations([{ id: 'x', account_id: 'zz', category_id: 'yy' }], accounts, categories) as Array<{ account?: unknown; category?: unknown }>;
    expect(r[0].account).toBeUndefined();
    expect(r[0].category).toBeUndefined();
  });
});
