import { describe, it, expect } from 'vitest';
import {
  FALLBACK_COLOR,
  accountBalanceBars,
  balanceAtStartOf,
  balanceBarsOfType,
  categoryReport,
  chartConfigOf,
  creditAvailableBars,
  filterTransactions,
  hasNonZero,
  isExcludedFromIncomeExpense,
  isTransferLike,
  monthlyReport,
  overdraftAvailableBars,
  totalsByType,
  transactionCategoryName,
  usedLimitBars,
  type AnalyticsAccount,
  type AnalyticsFilterValues,
  type AnalyticsTransaction,
} from '@/lib/analytics/analyticsData';

const categories = [
  { id: 'c-mer', name: 'Mercado', color: '#111' },
  { id: 'c-sal', name: 'Salário', color: '#222' },
  { id: 'c-lua', name: 'Lazer', color: null },
  { id: 'c-pf', name: 'Pagamento de Fatura', color: '#333' },
];

let seq = 0;
const tx = (over: Partial<AnalyticsTransaction>): AnalyticsTransaction => ({
  id: `t${++seq}`, description: 'x', amount: 10, date: '2026-12-10', type: 'expense',
  category: '', category_id: 'c-mer', account_id: 'a1', status: 'completed', ...over,
});

const acc = (over: Partial<AnalyticsAccount>): AnalyticsAccount => ({
  id: 'a1', name: 'Conta', type: 'checking', balance: 0, color: '#abc', ...over,
});

const filters = (over: Partial<AnalyticsFilterValues> = {}): AnalyticsFilterValues => ({
  searchTerm: '', filterType: 'all', filterAccount: 'all', filterCategory: 'all', filterStatus: 'all',
  dateFilter: 'all', selectedMonth: new Date(2026, 11, 1), ...over,
});

describe('categoria e transferências', () => {
  it('nome da categoria: transferência, cadastrada, texto livre, ou sem categoria', () => {
    expect(transactionCategoryName(tx({ type: 'transfer' }), categories)).toBe('Transferência');
    expect(transactionCategoryName(tx({ to_account_id: 'b' }), categories)).toBe('Transferência');
    expect(transactionCategoryName(tx({ category_id: 'c-sal' }), categories)).toBe('Salário');
    expect(transactionCategoryName(tx({ category_id: 'nao-existe' }), categories)).toBe('Sem categoria');
    expect(transactionCategoryName(tx({ category_id: null, category: 'Feira' }), categories)).toBe('Feira');
    expect(transactionCategoryName(tx({ category_id: null, category: '0b6f8a52-3c1e-4d5a-9f7e-2a1b3c4d5e6f' }), categories)).toBe('Sem categoria');
  });

  it('isTransferLike: tipo transfer, saída com destino ou qualquer vinculado', () => {
    expect(isTransferLike(tx({ to_account_id: 'b' }))).toBe(true);
    expect(isTransferLike(tx({ type: 'transfer', linked_transaction_id: 'l' }))).toBe(true);
    expect(isTransferLike(tx({ type: 'transfer' }))).toBe(true);
    expect(isTransferLike(tx({}))).toBe(false);
  });

  it('isExcludedFromIncomeExpense: os dois lados do pagamento de fatura, como transferência', () => {
    expect(isExcludedFromIncomeExpense(tx({ type: 'income', linked_transaction_id: 'l' }))).toBe(true);
    expect(isExcludedFromIncomeExpense(tx({ type: 'expense', linked_transaction_id: 'l' }))).toBe(true);
    expect(isExcludedFromIncomeExpense(tx({ to_account_id: 'b' }))).toBe(true);
    expect(isExcludedFromIncomeExpense(tx({ type: 'income' }))).toBe(false);
    // previsto ultrapassado (sinal invertido) vale zero; o que ainda resta conta
    expect(isExcludedFromIncomeExpense(tx({ type: 'income', amount: -24, is_provision: true }))).toBe(true);
    expect(isExcludedFromIncomeExpense(tx({ type: 'income', amount: 476, is_provision: true }))).toBe(false);
  });
});

describe('filterTransactions', () => {
  const now = new Date(2026, 11, 22);
  const list = [
    tx({ description: 'Pão', date: '2026-12-05' }),
    tx({ description: 'Salário', type: 'income', category_id: 'c-sal', date: '2026-11-30', status: 'pending', account_id: 'a2' }),
    tx({ description: 'Cinema', category_id: 'c-lua', date: '2027-01-02' }),
  ];

  it('busca na descrição e no nome da categoria, sem diferenciar maiúsculas', () => {
    expect(filterTransactions(list, filters({ searchTerm: 'PÃO' }), categories, now).map((t) => t.description)).toEqual(['Pão']);
    expect(filterTransactions(list, filters({ searchTerm: 'lazer' }), categories, now).map((t) => t.description)).toEqual(['Cinema']);
  });

  it('tipo, conta, categoria e status', () => {
    expect(filterTransactions(list, filters({ filterType: 'income' }), categories, now)).toHaveLength(1);
    expect(filterTransactions(list, filters({ filterAccount: 'a2' }), categories, now)[0].description).toBe('Salário');
    expect(filterTransactions(list, filters({ filterCategory: 'c-lua' }), categories, now)[0].description).toBe('Cinema');
    expect(filterTransactions(list, filters({ filterStatus: 'pending' }), categories, now)).toHaveLength(1);
  });

  it('períodos: mês atual, mês escolhido, intervalo (precisa das duas datas)', () => {
    const names = (f: Partial<AnalyticsFilterValues>) => filterTransactions(list, filters(f), categories, now).map((t) => t.description);
    expect(names({ dateFilter: 'current_month' })).toEqual(['Pão']);
    expect(names({ dateFilter: 'month_picker', selectedMonth: new Date(2026, 10, 15) })).toEqual(['Salário']);
    expect(names({ dateFilter: 'custom', customStartDate: new Date(2026, 11, 1), customEndDate: new Date(2027, 0, 31) })).toEqual(['Pão', 'Cinema']);
    expect(names({ dateFilter: 'custom', customStartDate: new Date(2026, 11, 1) })).toEqual([]);
  });
});

describe('categoryReport', () => {
  const list = [
    tx({ amount: -30, category_id: 'c-mer' }),
    tx({ amount: -10, category_id: 'c-mer' }),
    tx({ amount: -60, category_id: 'c-lua' }),
    tx({ amount: -999, category_id: 'c-pf' }),              // Pagamento de Fatura: fora
    tx({ amount: -5, category_id: null, category: '' }),    // Sem categoria: fora
    tx({ amount: 1000, type: 'income', category_id: 'c-sal' }),
  ];

  it('despesas: soma absoluta por categoria, ordem decrescente, percentual e cor', () => {
    expect(categoryReport(list, 'expense', categories)).toEqual([
      { category: 'Lazer', amount: 60, color: FALLBACK_COLOR, percentage: 60, fill: FALLBACK_COLOR },
      { category: 'Mercado', amount: 40, color: '#111', percentage: 40, fill: '#111' },
    ]);
  });

  it('receitas', () => {
    expect(categoryReport(list, 'income', categories)).toEqual([
      { category: 'Salário', amount: 1000, color: '#222', percentage: 100, fill: '#222' },
    ]);
  });

  it('sem linhas: lista vazia', () => {
    expect(categoryReport([], 'expense', categories)).toEqual([]);
  });
});

describe('totais e saldo mensal', () => {
  it('totalsByType soma valores absolutos', () => {
    expect(totalsByType([tx({ amount: -30 }), tx({ amount: 100, type: 'income' }), tx({ amount: -20 })])).toEqual({ income: 100, expenses: 50 });
  });

  it('saldo no início do dia: atual − concluídas desde o dia + pendentes antes', () => {
    const accounts = [acc({ balance: 1000 }), acc({ id: 'a2', balance: 500, ignored: true })];
    const all = [
      tx({ amount: -100, date: '2026-12-15', status: 'completed' }),                  // depois: desfaz (+100)
      tx({ amount: 300, type: 'income', date: '2026-12-01', status: 'completed' }),   // no dia: desfaz (−300)
      tx({ amount: -50, date: '2026-11-20', status: 'pending' }),                     // pendente antes: conta (−50)
      tx({ amount: -70, date: '2026-12-20', status: 'pending' }),                     // pendente depois: ignora
      tx({ amount: -40, date: '2026-11-10', status: 'completed' }),                   // concluída antes: já no saldo
      tx({ amount: -999, date: '2026-12-15', to_account_id: 'b' }),                   // transferência: ignora
    ];
    expect(balanceAtStartOf(new Date(2026, 11, 1), all, accounts)).toBe(1000 + 100 - 300 - 50);
  });

  it('monthlyReport: receitas/despesas por mês em ordem e saldo no fim do mês', () => {
    const accounts = [acc({ balance: 1000 })];
    const list = [
      tx({ amount: -100, date: '2026-12-15' }),
      tx({ amount: 300, type: 'income', date: '2026-11-05' }),
      tx({ amount: -20, date: '2026-11-25' }),
    ];
    expect(monthlyReport(list, list, accounts)).toEqual([
      { month: 'nov/26', receitas: 300, despesas: 20, saldo: 1100 },   // fim de nov: desfaz a despesa de dez
      { month: 'dez/26', receitas: 0, despesas: 100, saldo: 1000 },
    ]);
  });
});

describe('gráficos de contas (em reais)', () => {
  const accounts = [
    acc({ id: 'cc', name: 'Inter - PJ', type: 'checking', balance: -200, credit_limit: 1000 }), // limite R$ 1.000
    acc({ id: 'po', name: 'Poupança', type: 'savings', balance: 300 }),
    acc({ id: 'ca', name: 'Nubank', type: 'credit', balance: -400, credit_limit: 5000 }),       // limite R$ 5.000
    acc({ id: 'cb', name: 'Visa', type: 'credit', balance: 50, credit_limit: 1000 }),           // saldo a favor
    acc({ id: 'ig', name: 'Ignorada', type: 'checking', balance: -10, credit_limit: 0, ignored: true }),
  ];

  it('saldos por conta: nome curto, sinal e cartão só com saldo a favor', () => {
    expect(accountBalanceBars(accounts)).toEqual([
      { name: 'Inter', balance: -200, positiveBalance: undefined, negativeBalance: -200, color: '#abc' },
      { name: 'Poupança', balance: 300, positiveBalance: 300, negativeBalance: undefined, color: '#abc' },
      { name: 'Visa', balance: 50, positiveBalance: 50, negativeBalance: undefined, color: '#abc' },
    ]);
    expect(balanceBarsOfType(accounts, 'savings').map((b) => b.balance)).toEqual([300]);
  });

  it('crédito disponível do cartão em reais: limite − usado + saldo a favor', () => {
    expect(creditAvailableBars(accounts).map((b) => [b.name, b.balance])).toEqual([['Nubank', 4600], ['Visa', 1050]]);
  });

  it('cheque especial disponível em reais (sem a ignorada)', () => {
    expect(overdraftAvailableBars(accounts).map((b) => [b.name, b.balance])).toEqual([['Inter', 800]]);
  });

  it('limite usado inclui contas ignoradas (comportamento original)', () => {
    expect(usedLimitBars(accounts, 'checking').map((b) => [b.name, b.balance, b.positiveBalance])).toEqual([['Inter', 200, 200], ['Ignorada', 10, 10]]);
    expect(usedLimitBars(accounts, 'credit').map((b) => b.balance)).toEqual([400, 0]);
  });

  it('config de cores e visibilidade', () => {
    expect(chartConfigOf([{ name: 'A', color: '#1' }])).toEqual({ A: { label: 'A', color: '#1' } });
    expect(hasNonZero([{ balance: 0 }])).toBe(false);
    expect(hasNonZero([{ balance: 0 }, { balance: -1 }])).toBe(true);
  });
});
