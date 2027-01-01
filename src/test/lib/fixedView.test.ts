import { describe, it, expect } from 'vitest';
import {
  buildFixedExportRows,
  changedFields,
  dateWithDay,
  filterAndSortFixed,
  fixedStats,
  matchesFixedSearch,
  toSeriesUpdates,
  type FixedFilterValues,
  type FixedItem,
} from '@/lib/fixed/fixedView';

const item = (over: Partial<FixedItem>): FixedItem => ({
  id: 'x', description: 'Aluguel', amount: -1500, date: '2026-12-05', type: 'expense',
  category_id: 'c1', account_id: 'a1', is_provision: false, ...over,
});
const f = (over: Partial<FixedFilterValues> = {}): FixedFilterValues => ({
  searchTerm: '', filterType: 'all', categoryId: 'all', accountId: 'all', isProvision: 'all', sortBy: 'data', ...over,
});

describe('busca', () => {
  it('por descrição ou valor (vírgula, + e -)', () => {
    expect(matchesFixedSearch(item({}), 'alug')).toBe(true);
    expect(matchesFixedSearch(item({ amount: 99.9 }), '99,9')).toBe(true);
    expect(matchesFixedSearch(item({ amount: 1500 }), '+1500')).toBe(true);
    expect(matchesFixedSearch(item({ amount: -1500 }), '+1500')).toBe(false);
    expect(matchesFixedSearch(item({ amount: -1500 }), '-1500')).toBe(true);
    expect(matchesFixedSearch(item({ amount: 1500 }), '-1500')).toBe(false);
    expect(matchesFixedSearch(item({}), 'mercado')).toBe(false);
    expect(matchesFixedSearch(item({}), '')).toBe(true);
  });
});

describe('filtro e ordenação', () => {
  const list = [
    item({ id: 'a', description: 'Aluguel', amount: -1500, date: '2026-01-20', type: 'expense' }),
    item({ id: 'b', description: 'Salário', amount: 5000, date: '2026-03-05', type: 'income', category_id: 'c2' }),
    item({ id: 'c', description: 'Mercado', amount: -800, date: '2026-02-10', is_provision: true, account_id: 'a2' }),
  ];
  const ids = (r: FixedItem[]) => r.map((t) => t.id);

  it('ordena pelo dia do mês (ignora mês/ano), nos dois sentidos', () => {
    expect(ids(filterAndSortFixed(list, f(), 'asc'))).toEqual(['b', 'c', 'a']);
    expect(ids(filterAndSortFixed(list, f(), 'desc'))).toEqual(['a', 'c', 'b']);
  });

  it('ordena por valor', () => {
    expect(ids(filterAndSortFixed(list, f({ sortBy: 'valor' }), 'asc'))).toEqual(['a', 'c', 'b']);
    expect(ids(filterAndSortFixed(list, f({ sortBy: 'valor' }), 'desc'))).toEqual(['b', 'c', 'a']);
  });

  it('filtra por tipo, categoria, conta e provisão sem alterar a lista original', () => {
    expect(ids(filterAndSortFixed(list, f({ filterType: 'income' }), 'asc'))).toEqual(['b']);
    expect(ids(filterAndSortFixed(list, f({ categoryId: 'c2' }), 'asc'))).toEqual(['b']);
    expect(ids(filterAndSortFixed(list, f({ accountId: 'a2' }), 'asc'))).toEqual(['c']);
    expect(ids(filterAndSortFixed(list, f({ isProvision: 'true' }), 'asc'))).toEqual(['c']);
    expect(ids(filterAndSortFixed(list, f({ isProvision: 'false' }), 'asc'))).toEqual(['b', 'a']);
    expect(ids(list)).toEqual(['a', 'b', 'c']);
  });

  it('totais', () => {
    expect(fixedStats(list)).toEqual({ totalFixed: 3, monthlyIncome: 5000, monthlyExpenses: 2300, monthlyBalance: 2700 });
  });
});

describe('edição', () => {
  const original = item({ date: new Date(2026, 11, 5), invoice_month: null });

  it('só os campos alterados; mesma data em texto x Date não conta', () => {
    expect(changedFields(original, item({ date: '2026-12-05', invoice_month: null }))).toEqual({});
    expect(changedFields(original, item({ amount: -1600, date: '2026-12-06', invoice_month: null }))).toEqual({ amount: -1600, date: '2026-12-06' });
  });

  it('categoria só se tiver valor; mês da fatura marca override', () => {
    expect(changedFields(original, item({ category_id: null, date: '2026-12-05', invoice_month: null }))).toEqual({});
    expect(changedFields(original, item({ date: '2026-12-05', invoice_month: '2027-01' })))
      .toEqual({ invoice_month: '2027-01', invoice_month_overridden: true });
  });

  it('sem mudar nada: mês da fatura ausente (null, undefined ou vazio) não conta como mudança', () => {
    expect(changedFields(original, item({ date: '2026-12-05', invoice_month: undefined }))).toEqual({});
    expect(changedFields(original, item({ date: '2026-12-05', invoice_month: '' }))).toEqual({});
  });

  it('ligar e desligar "valor previsto"', () => {
    expect(changedFields(original, item({ date: '2026-12-05', is_provision: true }))).toEqual({ is_provision: true });
    expect(changedFields(item({ is_provision: null }), item({ is_provision: false }))).toEqual({});
  });

  it('dia do vencimento cabe no mês da série (31 em fevereiro não vira março)', () => {
    expect(dateWithDay('2027-02-10', 31)).toBe('2027-02-28');
    expect(dateWithDay('2028-02-10', 30)).toBe('2028-02-29');
    expect(dateWithDay(new Date(2027, 0, 10), 31)).toBe('2027-01-31');
  });

  it('data da série vira AAAA-MM-DD local', () => {
    expect(toSeriesUpdates({ date: new Date(2026, 11, 31), amount: 5 })).toEqual({ date: '2026-12-31', amount: 5 });
  });
});

describe('exportação', () => {
  it('linhas com conta, categoria, dia, meses pendentes e provisão', () => {
    const rows = buildFixedExportRows(
      [item({ id: 's1', amount: -1500.5, category: { name: 'Moradia' }, is_provision: true }), item({ id: 's2', type: 'income', account_id: 'zz' })],
      [{ id: 'a1', name: 'Inter' }],
      new Map([['s1', 7]]),
    );
    expect(rows).toEqual([
      { Descrição: 'Aluguel', Valor: '1.500,50', Tipo: 'Despesa', Conta: 'Inter', Categoria: 'Moradia', 'Dia do Mês': 5, 'Meses Gerados': 7, 'Valor previsto': 'Sim' },
      { Descrição: 'Aluguel', Valor: '1.500,00', Tipo: 'Receita', Conta: '', Categoria: '', 'Dia do Mês': 5, 'Meses Gerados': 0, 'Valor previsto': 'Não' },
    ]);
  });
});
