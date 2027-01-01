/** Edição no Planejamento: o que o formulário envia para a série. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { Transaction, Account } from '@/types';

const toast = vi.fn();
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/hooks/useCategories', () => ({ useCategories: () => ({ categories: [] }) }));
// Select do Radix não abre no jsdom: um <select>/<button> simples no lugar dos campos
vi.mock('@/components/edit-transaction/EditTransactionFormFields', () => ({
  EditTransactionFormFields: (p: {
    onFormDataChange: (u: object) => void; onDayOfMonthChange: (d: number) => void; dayOfMonth: number;
  }) => (
    <>
      <span data-testid="dia">{p.dayOfMonth}</span>
      <button type="button" onClick={() => p.onDayOfMonthChange(31)}>dia 31</button>
      <button type="button" onClick={() => p.onFormDataChange({ type: 'income', category_id: '' })}>receita</button>
    </>
  ),
}));
const { EditFixedTransactionModal } = await import('@/components/fixedtransactions/EditFixedTransactionModal');

const tx = {
  id: 'p1', description: 'Aluguel', amount: -1500, date: new Date(2027, 1, 10), type: 'expense',
  category_id: 'c1', account_id: 'a1', status: 'pending', is_fixed: true, is_provision: false, invoice_month: null,
} as unknown as Transaction;
const onEdit = vi.fn();
const open = (t = tx) => render(
  <EditFixedTransactionModal open onOpenChange={() => {}} onEditTransaction={onEdit} transaction={t} accounts={[] as Account[]} hideStatusAndInvoice />
);
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Salvar Alterações' }));

beforeEach(() => { vi.clearAllMocks(); });

describe('EditFixedTransactionModal', () => {
  it('dia 31 numa série que começa em fevereiro: data válida + dia escolhido', () => {
    open();
    expect(screen.getByTestId('dia').textContent).toBe('10');
    fireEvent.click(screen.getByText('dia 31'));
    save();
    expect(onEdit.mock.calls[0][0]).toMatchObject({ date: '2027-02-28', day_of_month: 31, amount: -1500 });
  });

  it('sem mudar o dia, não envia day_of_month', () => {
    open();
    save();
    expect(onEdit.mock.calls[0][0]).not.toHaveProperty('day_of_month');
  });

  it('trocar o tipo sem escolher categoria é recusado com aviso', () => {
    open();
    fireEvent.click(screen.getByText('receita'));
    save();
    expect(onEdit).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'Ao trocar o tipo, selecione uma categoria.' }));
  });

  it('liga "valor previsto"', () => {
    open();
    fireEvent.click(screen.getByRole('switch'));
    save();
    expect(onEdit.mock.calls[0][0]).toMatchObject({ is_provision: true });
  });
});
