/**
 * Mês da fatura: o app usa o mês gravado (mantido pelo banco) e só calcula
 * quando não há. Os casos de cálculo são os mesmos de
 * supabase/tests/invoice_month_maintenance_test.sql (calc_invoice_month),
 * garantindo que app e banco calculam igual.
 */
import { describe, it, expect } from 'vitest';
import { calculateInvoiceMonthByDue, effectiveInvoiceMonth } from '@/lib/dateUtils';

const d = (s: string) => { const [y, m, day] = s.split('-').map(Number); return new Date(y, m - 1, day); };

describe('calculateInvoiceMonthByDue = calc_invoice_month (SQL)', () => {
  it.each([
    ['2027-01-03', 5, 12, '2027-01'],
    ['2027-01-05', 5, 12, '2027-01'],
    ['2027-01-06', 5, 12, '2027-02'],
    ['2027-01-20', 25, 5, '2027-02'],
    ['2027-01-28', 25, 5, '2027-03'],
    ['2027-12-28', 25, 5, '2028-02'],
  ])('%s fecha %i vence %i -> %s', (date, closing, due, expected) => {
    expect(calculateInvoiceMonthByDue(d(date), closing, due)).toBe(expected);
  });
});

describe('effectiveInvoiceMonth', () => {
  const card = { closing_date: 5, due_date: 12 };

  it('usa o mês gravado, mesmo que o fechamento atual dê outro', () => {
    // gravado com o fechamento antigo; hoje o cálculo daria 2027-01
    expect(effectiveInvoiceMonth({ invoice_month: '2027-02' }, d('2027-01-03'), card)).toBe('2027-02');
  });

  it('sem mês gravado, calcula pelo fechamento', () => {
    expect(effectiveInvoiceMonth({ invoice_month: null }, d('2027-01-06'), card)).toBe('2027-02');
  });

  it('cartão sem dia de fechamento: mês da data', () => {
    expect(effectiveInvoiceMonth({}, d('2027-03-10'), { closing_date: null })).toBe('2027-03');
  });
});
