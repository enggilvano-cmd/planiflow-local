import { describe, it, expect } from 'vitest';
import { dueBillAmounts, nextDueDate } from '@/lib/notifications';

const tx = (o: Record<string, unknown> = {}): Parameters<typeof dueBillAmounts>[1][number] => ({
  account_id: 'inter', type: 'expense', status: 'completed', amount: -100, date: '2026-12-10', invoice_month: '2027-01', ...o,
});
// Fecha dia 30, vence dia 7: a fatura que vence em janeiro fechou em dezembro
const inter = { id: 'inter', closing_date: 30, due_date: 7 };
const vespera = new Date(2027, 0, 6);

describe('nextDueDate', () => {
  it('usa este mês até o dia do vencimento; depois, o mês seguinte', () => {
    expect(nextDueDate(7, new Date(2027, 0, 7))).toEqual(new Date(2027, 0, 7));
    expect(nextDueDate(7, new Date(2027, 0, 8))).toEqual(new Date(2027, 1, 7));
    expect(nextDueDate(1, new Date(2026, 11, 31))).toEqual(new Date(2027, 0, 1));
  });

  it('dia 31 vira o último dia dos meses mais curtos', () => {
    expect(nextDueDate(31, new Date(2027, 1, 10))).toEqual(new Date(2027, 1, 28));
  });
});

describe('dueBillAmounts (sino)', () => {
  it('soma a fatura que está vencendo, não a que fecha neste mês', () => {
    const txs = [tx(), tx({ amount: -999, invoice_month: '2027-02' })];
    expect(dueBillAmounts([inter], txs, vespera)).toEqual({ inter: 100 });
  });

  it('inclui parcela com data de compra antiga', () => {
    expect(dueBillAmounts([inter], [tx({ date: '2026-03-01' })], vespera).inter).toBe(100);
  });

  it('desconta pagamentos sem deixar resíduo e ignora pendentes', () => {
    const txs = [
      tx({ amount: -0.1 }), tx({ amount: -0.2 }), tx({ type: 'income', amount: 0.3 }), tx({ amount: -50, status: 'pending' }),
    ];
    expect(dueBillAmounts([inter], txs, vespera).inter).toBe(0);
  });

  it('sem mês gravado, calcula pela data', () => {
    expect(dueBillAmounts([inter], [tx({ invoice_month: null })], vespera).inter).toBe(100);
  });
});
