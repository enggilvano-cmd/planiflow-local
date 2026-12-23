/**
 * Cards da tela de Transações: transferências e pagamentos de fatura não
 * entram em receitas/despesas (como no Dashboard), exceto ao filtrar por
 * Transferência.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const rpcCalls: Record<string, unknown>[] = [];
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'u1' } } } }) },
    rpc: async (_fn: string, params: Record<string, unknown>) => {
      rpcCalls.push(params);
      return { data: [{ total_income: 0, total_expenses: 0, balance: 0 }], error: null };
    },
  },
}));

const { useTransactionsPageLogic } = await import('@/hooks/useTransactionsPageLogic');

const noop = () => {};
const props = (filterType: string) => ({
  transactions: [], allTransactions: [], accounts: [], categories: [],
  filterType, onFilterTypeChange: noop, filterStatus: 'all', onFilterStatusChange: noop,
  filterIsFixed: 'all', onFilterIsFixedChange: noop, filterIsProvision: 'all', onFilterIsProvisionChange: noop,
  filterAccountType: 'all', onFilterAccountTypeChange: noop, filterAccount: 'all', onFilterAccountChange: noop,
  filterCategory: 'all', onFilterCategoryChange: noop, filterInvoiceMonth: 'all', onFilterInvoiceMonthChange: noop,
  periodFilter: 'all', onPeriodFilterChange: noop, selectedMonth: new Date(2026, 11, 1), onSelectedMonthChange: noop,
  customStartDate: undefined, customEndDate: undefined, dateFrom: '', dateTo: '',
  onDateFromChange: noop, onDateToChange: noop, search: '', onDeleteTransaction: async () => {},
});

describe('totais dos cards de Transações', () => {
  beforeEach(() => { rpcCalls.length = 0; });

  it.each([
    ['all', false],
    ['income', false],
    ['expense', false],
    ['transfer', true],
  ])('filtro de tipo %s -> p_include_transfers %s', async (filterType, expected) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    renderHook(() => useTransactionsPageLogic(props(filterType) as any));
    await waitFor(() => expect(rpcCalls.length).toBeGreaterThan(0));
    expect(rpcCalls.at(-1)).toMatchObject({ p_type: filterType, p_include_transfers: expected });
  });
});
