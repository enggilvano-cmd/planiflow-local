import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { format, subMonths } from 'date-fns';

const { useTransactions, accounts } = vi.hoisted(() => ({
  useTransactions: vi.fn(),
  accounts: ['Com crédito', 'Zerada', 'A pagar'].map((name) => ({
    id: name, name, type: 'credit', balance: 0, color: '#000', credit_limit: 1000, closing_date: 5, due_date: 15,
  })),
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/hooks/queries/useAccounts', () => ({ useAccounts: () => ({ accounts }) }));
vi.mock('@/hooks/queries/useTransactions', () => ({ useTransactions }));
vi.mock('@/context/SettingsContext', () => ({ useSettings: () => ({ settings: { language: 'pt-BR', currency: 'BRL' } }) }));

import { CreditBillsPage } from '@/components/creditbills/CreditBillsPage';

const month = format(new Date(), 'yyyy-MM');
const tx = (account_id: string, type: string, amount: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: `${account_id}-${type}-${amount}`, description: 'x', account_id, type, amount, status: 'completed',
  date: new Date(), invoice_month: month, ...over,
});

function abrir(hideZeroBalance: boolean): void {
  localStorage.setItem('credit-bills-filters', JSON.stringify({
    selectedAccountId: 'all', filterBillStatus: 'all', filterPaymentStatus: 'all', hideZeroBalance,
    selectedMonthOffset: 0, searchTerm: '', sortBy: 'date', sortOrder: 'asc',
  }));
  render(<CreditBillsPage onPayCreditCard={vi.fn()} onReversePayment={vi.fn()} />);
}

describe('CreditBillsPage', () => {
  beforeEach(() => {
    localStorage.clear();
    useTransactions.mockReturnValue({ transactions: [
      tx('Com crédito', 'income', 26.46),
      // 0,1 + 0,2 - 0,3 deixa resíduo de ponto flutuante: continua zerada
      tx('Zerada', 'expense', -0.1), tx('Zerada', 'expense', -0.2), tx('Zerada', 'income', 0.3),
      tx('A pagar', 'expense', -50),
    ] });
  });

  it('"Ocultar faturas zeradas" esconde só a zerada; a negativa (crédito) fica visível', () => {
    abrir(true);
    expect(screen.queryByTitle('Zerada')).toBeNull();
    expect(screen.getByTitle('Com crédito')).toBeTruthy();
    expect(screen.getByTitle('A pagar')).toBeTruthy();
  });

  it('sem o filtro, mostra todas', () => {
    abrir(false);
    expect(screen.getByTitle('Zerada')).toBeTruthy();
  });

  it('resíduo de soma negativo não aparece como "-R$ 0,00"', () => {
    useTransactions.mockReturnValue({ transactions: [
      tx('Zerada', 'income', 0.1), tx('Zerada', 'income', 0.2), tx('Zerada', 'expense', -0.3),
    ] });
    abrir(false);
    expect(screen.queryAllByText(/-\s*R\$\s*0,00/)).toHaveLength(0);
  });

  it('busca o histórico completo e soma compras antigas no limite usado', () => {
    useTransactions.mockReturnValue({ transactions: [
      tx('A pagar', 'expense', -200, { date: subMonths(new Date(), 20), invoice_month: format(subMonths(new Date(), 20), 'yyyy-MM') }),
    ] });
    abrir(false);
    const args = useTransactions.mock.calls[0][0];
    expect(args).toMatchObject({ accountType: 'credit', pageSize: null });
    expect(args.dateFrom).toBeUndefined();
    expect(screen.getByText(/200,00 \/ .*1\.000,00/)).toBeTruthy();
  });
});
