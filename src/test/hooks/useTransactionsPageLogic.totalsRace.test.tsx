/**
 * Totais da tela de Transações: trocando o filtro rápido, a resposta do filtro
 * ANTIGO chegava depois e sobrescrevia os totais do filtro atual.
 */
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

type Totals = { total_income: number; total_expenses: number; balance: number };
const pending: { type: string; resolve: (v: { data: Totals[]; error: null }) => void }[] = [];
const getSession = vi.fn(async () => ({ data: { session: { user: { id: 'u1' } } } }));
const getUser = vi.fn(async () => ({ data: { user: { id: 'u1' } } }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: { getSession: () => getSession(), getUser: () => getUser() },
    rpc: (_fn: string, params: { p_type: string }) =>
      new Promise((resolve) => pending.push({ type: params.p_type, resolve })),
    from: () => ({ select: () => ({ eq: () => ({ eq: () => Promise.resolve({ count: 0, data: [], error: null }) }) }) }),
  },
}));

const { useTransactionsPageLogic } = await import('@/hooks/useTransactionsPageLogic');

const noop = () => {};
const baseProps = {
  transactions: [], allTransactions: [], accounts: [], categories: [],
  filterType: 'all', onFilterTypeChange: noop, filterStatus: 'all', onFilterStatusChange: noop,
  filterIsFixed: 'all', onFilterIsFixedChange: noop, filterIsProvision: 'all', onFilterIsProvisionChange: noop,
  filterAccountType: 'all', onFilterAccountTypeChange: noop, filterAccount: 'all', onFilterAccountChange: noop,
  filterCategory: 'all', onFilterCategoryChange: noop, filterInvoiceMonth: 'all', onFilterInvoiceMonthChange: noop,
  periodFilter: 'all', onPeriodFilterChange: noop, selectedMonth: new Date(2026, 11, 1), onSelectedMonthChange: noop,
  customStartDate: undefined, customEndDate: undefined, dateFrom: '', dateTo: '',
  onDateFromChange: noop, onDateToChange: noop, search: '', onDeleteTransaction: async () => {},
};

describe('totais agregados', () => {
  it('resposta atrasada do filtro anterior não sobrescreve a do filtro atual', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { result, rerender } = renderHook((p: any) => useTransactionsPageLogic(p), { initialProps: baseProps });
    await waitFor(() => expect(pending.some((p) => p.type === 'all')).toBe(true));

    rerender({ ...baseProps, filterType: 'expense' });
    await waitFor(() => expect(pending.some((p) => p.type === 'expense')).toBe(true));

    // filtro atual responde primeiro, o antigo depois
    await act(async () => {
      pending.find((p) => p.type === 'expense')!.resolve({ data: [{ total_income: 0, total_expenses: 50, balance: -50 }], error: null });
    });
    await act(async () => {
      pending.find((p) => p.type === 'all')!.resolve({ data: [{ total_income: 999, total_expenses: 1, balance: 998 }], error: null });
    });

    expect(result.current.aggregatedTotals).toEqual({ income: 0, expenses: 50, balance: -50 });
    expect(getUser).not.toHaveBeenCalled(); // sessão local, sem ida ao servidor de auth
  });
});
