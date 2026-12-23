/**
 * Pagamento de fatura (despesa na conta + receita no cartão, vinculadas) é
 * movimentação entre contas: fica fora de receitas/despesas como as transferências.
 */
import { describe, it, expect } from 'vitest';
import { calculateCorrectTotals, isBillPayment, isTransferLike } from '@/lib/transferFilterUtils';

const tx = (o: Record<string, unknown>) => ({ id: 'x', type: 'expense' as const, amount: -10, ...o });

describe('isBillPayment / isTransferLike', () => {
  it('reconhece os dois lados do pagamento de fatura', () => {
    expect(isBillPayment(tx({ type: 'expense', linked_transaction_id: 'b' }))).toBe(true);
    expect(isBillPayment(tx({ type: 'income', linked_transaction_id: 'a' }))).toBe(true);
    expect(isBillPayment(tx({ type: 'transfer', linked_transaction_id: 'a' }))).toBe(false);
    expect(isBillPayment(tx({}))).toBe(false);
  });

  it('transferências e pagamentos de fatura são movimentação entre contas', () => {
    expect(isTransferLike(tx({ type: 'transfer' }))).toBe(true);
    expect(isTransferLike(tx({ to_account_id: 'b' }))).toBe(true);
    expect(isTransferLike(tx({ type: 'expense', linked_transaction_id: 'b' }))).toBe(true);
    expect(isTransferLike(tx({ type: 'income', linked_transaction_id: 'a' }))).toBe(true);
    expect(isTransferLike(tx({ type: 'income', amount: 10 }))).toBe(false);
  });

  it('totais ignoram o pagamento de fatura', () => {
    const totals = calculateCorrectTotals([
      tx({ id: 'compra', type: 'expense', amount: -300 }),
      tx({ id: 'pag-conta', type: 'expense', amount: -300, linked_transaction_id: 'pag-cartao' }),
      tx({ id: 'pag-cartao', type: 'income', amount: 300, linked_transaction_id: 'pag-conta' }),
      tx({ id: 'salario', type: 'income', amount: 1000 }),
    ] as never);
    expect(totals).toMatchObject({ totalIncome: 1000, totalExpense: 300 });
  });
});
