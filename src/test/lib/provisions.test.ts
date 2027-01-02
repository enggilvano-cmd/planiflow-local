/** Previsto × realizado: pendente ocupa o previsto, mas não é realizado. */
import { describe, it, expect } from 'vitest';
import { isOverspentProvision, provisionTotals } from '@/lib/provisions';
import type { Category, Transaction } from '@/types';

const tx = (o: Partial<Omit<Transaction, 'date'>> & { date?: string | Date }) => ({ type: 'income', category_id: 'c1', status: 'completed', date: '2027-01-04', amount: 0, ...o }) as unknown as Transaction;
const categories = [{ id: 'c1', name: 'Renda Extra', color: '#0f0' }, { id: 'c2', name: 'Saúde', color: '#00f' }] as Category[];
const run = (transactions: Transaction[], fixedTransactions = [tx({ amount: 1800, is_provision: true })], type: 'income' | 'expense' = 'income') =>
  provisionTotals({ transactions, fixedTransactions, categories, type, dateFrom: '2027-01-01', dateTo: '2027-01-31' });

describe('previsto × realizado', () => {
  it('previsto ultrapassado: só o resto com sinal invertido', () => {
    const p = (type: string, amount: number, is_provision = true) => isOverspentProvision({ type, amount, is_provision });
    expect([p('expense', 200), p('income', -24)]).toEqual([true, true]);
    expect([p('expense', -200), p('income', 476), p('expense', 0), p('expense', 200, false), p('income', -24, false)]).toEqual([false, false, false, false, false]);
  });

  it('receita pendente não conta como realizada', () => {
    expect(run([tx({ amount: 1324, status: 'pending' })])).toMatchObject([{ provisioned: 1800, completed: 0, pending: 1324 }]);
  });

  it('separa concluído de pendente e aceita data como Date', () => {
    expect(run([tx({ amount: 500 }), tx({ amount: 300, status: 'pending', date: new Date(2027, 0, 31) })]))
      .toMatchObject([{ completed: 500, pending: 300 }]);
  });

  it('ignora fixos, previstos, outro tipo, outra categoria e fora do período', () => {
    expect(run([
      tx({ amount: 1, is_fixed: true }), tx({ amount: 1, is_provision: true }), tx({ amount: -1, type: 'expense' }),
      tx({ amount: 1, category_id: 'c2' }), tx({ amount: 1, date: '2026-12-31' }), tx({ amount: 1, date: '2027-02-01' }),
    ])).toMatchObject([{ completed: 0, pending: 0 }]);
  });

  it('mostra quanto passou do previsto, somando realizado e pendente', () => {
    expect(run([tx({ amount: 500 }), tx({ amount: 1324, status: 'pending' })])).toMatchObject([{ completed: 500, pending: 1324, over: 24 }]);
    expect(run([tx({ amount: 1800 })])).toMatchObject([{ over: 0 }]);
  });

  it('dois previstos na mesma categoria se somam; despesas em valor positivo', () => {
    const fixed = [-200, -50].map((amount) => tx({ amount, type: 'expense', category_id: 'c2', is_provision: true }));
    expect(run([tx({ amount: -38.44, type: 'expense', category_id: 'c2' })], fixed, 'expense'))
      .toMatchObject([{ categoryName: 'Saúde', provisioned: 250, completed: 38.44, pending: 0 }]);
  });
});
