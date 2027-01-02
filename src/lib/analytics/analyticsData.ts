/**
 * Relatórios: cálculos PUROS dos gráficos (sem React).
 *
 * Extraído de AnalyticsPage (auditoria, item 23) sem mudar os números.
 * Unidade: TODOS os valores devolvidos estão em REAIS (como accounts.balance e
 * transactions.amount). Antes, "crédito disponível" (cartões e cheque especial)
 * saía em centavos e os outros gráficos em reais, cada um com sua formatação;
 * agora tudo sai em reais e a tela formata de um jeito só.
 */
import {
  endOfMonth,
  format,
  isSameMonth,
  isSameYear,
  isWithinInterval,
  startOfMonth,
} from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { createDateFromString } from '@/lib/dateUtils';
import { isTransferLike as isMovementBetweenAccounts } from '@/lib/transferFilterUtils';
import { isOverspentProvision } from '@/lib/provisions';

export interface AnalyticsAccount {
  id: string;
  name: string;
  type: 'checking' | 'savings' | 'credit' | 'investment' | 'meal_voucher';
  balance: number;
  color: string;
  /** CENTAVOS */
  /** Limite em REAIS */
  credit_limit?: number | null;
  ignored?: boolean;
}

export interface AnalyticsTransaction {
  id: string;
  description: string;
  amount: number;
  date: Date | string;
  type: 'income' | 'expense' | 'transfer';
  category: string;
  category_id?: string | null;
  accountId?: string;
  account_id?: string;
  status: 'pending' | 'completed';
  to_account_id?: string | null;
  linked_transaction_id?: string | null;
  is_provision?: boolean | null;
}

export interface AnalyticsCategory {
  id: string;
  name: string;
  color?: string | null;
}

export interface AnalyticsFilterValues {
  searchTerm: string;
  filterType: 'all' | 'income' | 'expense' | 'transfer';
  filterAccount: string;
  filterCategory: string;
  filterStatus: 'all' | 'pending' | 'completed';
  dateFilter: 'all' | 'current_month' | 'month_picker' | 'custom';
  selectedMonth: Date;
  customStartDate?: Date;
  customEndDate?: Date;
}

export const CHART_COLORS = [
  'hsl(var(--primary))',
  'hsl(var(--success))',
  'hsl(var(--warning))',
  'hsl(var(--destructive))',
  // Sem dourado (reservado ao previsto) e sem tons claros que somem no fundo
  '#0E7490',
  '#6D28D9',
  '#BE185D',
  '#4D7C0F',
  '#475569',
  '#C2410C',
];
/** Cor de categoria sem cor definida. */
export const FALLBACK_COLOR = '#8884d8';
const DEFAULT_ACCOUNT_COLOR = 'hsl(var(--primary))';
const UUID_LIKE = /^[0-9a-f-]{36}$/i;

const txDate = (t: AnalyticsTransaction): Date => (typeof t.date === 'string' ? createDateFromString(t.date) : t.date);
const txAccountId = (t: AnalyticsTransaction): string => t.account_id || t.accountId || '';

/** Nome da categoria para busca e exclusões: transferência, categoria cadastrada ou texto livre. */
export function transactionCategoryName(t: AnalyticsTransaction, categories: AnalyticsCategory[]): string {
  if (isMovementBetweenAccounts(t)) {return 'Transferência';} // inclui pagamento de fatura
  if (t.category_id) {
    return categories.find((c) => c.id === t.category_id)?.name || 'Sem categoria';
  }
  if (t.category && typeof t.category === 'string' && !UUID_LIKE.test(t.category)) {
    return t.category;
  }
  return 'Sem categoria';
}

function matchesPeriod(date: Date, f: AnalyticsFilterValues, now: Date): boolean {
  switch (f.dateFilter) {
    case 'all': return true;
    case 'current_month': return isSameMonth(date, now) && isSameYear(date, now);
    case 'month_picker': return isWithinInterval(date, { start: startOfMonth(f.selectedMonth), end: endOfMonth(f.selectedMonth) });
    case 'custom': return Boolean(f.customStartDate && f.customEndDate && date >= f.customStartDate && date <= f.customEndDate);
    default: return false;
  }
}

/** Aplica busca, tipo, conta, categoria, status e período. */
export function filterTransactions(
  transactions: AnalyticsTransaction[],
  f: AnalyticsFilterValues,
  categories: AnalyticsCategory[],
  now: Date = new Date(),
): AnalyticsTransaction[] {
  const term = f.searchTerm.toLowerCase();
  return transactions.filter((t) =>
    (!f.searchTerm
      || t.description.toLowerCase().includes(term)
      || transactionCategoryName(t, categories).toLowerCase().includes(term))
    && (f.filterType === 'all' || t.type === f.filterType)
    && (f.filterAccount === 'all' || txAccountId(t) === f.filterAccount)
    && (f.filterCategory === 'all' || t.category_id === f.filterCategory)
    && (f.filterStatus === 'all' || t.status === f.filterStatus)
    && matchesPeriod(txDate(t), f, now),
  );
}

/**
 * Movimentação entre contas: transferências e os dois lados do pagamento de
 * fatura. Fica fora de receitas/despesas (mesma regra do Dashboard). No saldo
 * acumulado também: os dois lados de cada par se anulam.
 */
export function isTransferLike(t: AnalyticsTransaction): boolean {
  return isMovementBetweenAccounts(t);
}

/** Fica fora de receitas/despesas: movimentação entre contas e previsto ultrapassado. */
export function isExcludedFromIncomeExpense(t: AnalyticsTransaction): boolean {
  return isTransferLike(t) || isOverspentProvision(t);
}

export interface CategorySlice {
  category: string;
  amount: number;
  color: string;
  percentage: number;
  fill: string;
}

const EXCLUDED_FROM_CATEGORY_CHART = new Set(['Pagamento de Fatura', 'Sem categoria']);

/**
 * Total por categoria (receitas ou despesas), em ordem decrescente, com o
 * percentual de cada uma. Ignora "Pagamento de Fatura" e "Sem categoria".
 * Recebe a lista já sem transferências.
 */
export function categoryReport(
  transactions: AnalyticsTransaction[],
  type: 'income' | 'expense',
  categories: AnalyticsCategory[],
): CategorySlice[] {
  const rows = transactions.filter((t) =>
    t.type === type && !EXCLUDED_FROM_CATEGORY_CHART.has(transactionCategoryName(t, categories)));
  if (rows.length === 0) {return [];}

  const totals = new Map<string, { amount: number; color: string }>();
  for (const t of rows) {
    const cat = categories.find((c) => c.id === t.category_id);
    const name = cat?.name || 'Sem categoria';
    const entry = totals.get(name) ?? { amount: 0, color: cat?.color || FALLBACK_COLOR };
    // despesas somam o valor absoluto; receitas, o valor como está (comportamento original)
    entry.amount += type === 'expense' ? Math.abs(t.amount) : t.amount;
    totals.set(name, entry);
  }

  const total = [...totals.values()].reduce((sum, e) => sum + e.amount, 0);
  return [...totals.entries()]
    .map(([category, e]) => ({ category, amount: e.amount, color: e.color, percentage: total > 0 ? (e.amount / total) * 100 : 0 }))
    .sort((a, b) => b.amount - a.amount)
    .map((item, i) => ({ ...item, fill: item.color || CHART_COLORS[i % CHART_COLORS.length] }));
}

export interface TotalsByType { income: number; expenses: number }

export function totalsByType(transactions: AnalyticsTransaction[]): TotalsByType {
  return transactions.reduce<TotalsByType>((acc, t) => {
    const amount = Math.abs(Number(t.amount) || 0);
    if (t.type === 'income') {acc.income += amount;}
    else if (t.type === 'expense') {acc.expenses += amount;}
    return acc;
  }, { income: 0, expenses: 0 });
}

/** Efeito no saldo: receita soma, despesa subtrai (transferências ficam de fora antes). */
const signedEffect = (t: AnalyticsTransaction): number => {
  if (t.type === 'income') {return Math.abs(t.amount);}
  if (t.type === 'expense') {return -Math.abs(t.amount);}
  return 0;
};

/**
 * Saldo no INÍCIO de um dia, ancorado no saldo atual das contas (não ignoradas):
 *   saldo atual − concluídas a partir do dia + pendentes antes do dia.
 * Usa TODAS as transações (o "saldo acumulado" não respeita os filtros).
 */
export function balanceAtStartOf(day: Date, allTransactions: AnalyticsTransaction[], accounts: AnalyticsAccount[]): number {
  const current = accounts.filter((a) => !a.ignored).reduce((sum, a) => sum + a.balance, 0);
  const dayKey = format(day, 'yyyy-MM-dd');
  let completedSince = 0;
  let pendingBefore = 0;
  for (const t of allTransactions) {
    if (isExcludedFromIncomeExpense(t)) {continue;}
    const key = format(txDate(t), 'yyyy-MM-dd');
    if (t.status === 'completed' && key >= dayKey) {completedSince += signedEffect(t);}
    else if (t.status === 'pending' && key < dayKey) {pendingBefore += signedEffect(t);}
  }
  return current - completedSince + pendingBefore;
}

export interface MonthlyPoint {
  /** "dez/26" */
  month: string;
  receitas: number;
  despesas: number;
  /** saldo real no fim do mês */
  saldo: number;
}

/**
 * Receitas e despesas por mês (da lista filtrada, sem transferências) e o saldo
 * real no fim de cada mês (de todas as transações).
 */
export function monthlyReport(
  filtered: AnalyticsTransaction[],
  allTransactions: AnalyticsTransaction[],
  accounts: AnalyticsAccount[],
): MonthlyPoint[] {
  const byMonth = new Map<string, { income: number; expenses: number }>();
  for (const t of filtered) {
    const key = format(txDate(t), 'yyyy-MM');
    const m = byMonth.get(key) ?? { income: 0, expenses: 0 };
    const amount = Math.abs(t.amount);
    if (t.type === 'income') {m.income += amount;}
    else if (t.type === 'expense') {m.expenses -= amount;}
    byMonth.set(key, m);
  }
  return [...byMonth.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, m]) => {
      const [year, month] = key.split('-').map((n) => parseInt(n, 10));
      return {
        month: format(new Date(year, month - 1, 1), 'MMM/yy', { locale: ptBR }),
        receitas: m.income,
        despesas: Math.abs(m.expenses),
        // início do mês seguinte = fim deste mês (Date usa mês 0-11)
        saldo: balanceAtStartOf(new Date(year, month, 1), allTransactions, accounts),
      };
    });
}

// ---------------------------------------------------------------------------
// Gráficos de contas (todos em REAIS)
// ---------------------------------------------------------------------------

export interface AccountBar {
  name: string;
  balance: number;
  positiveBalance?: number;
  negativeBalance?: number;
  color: string;
}

const shortName = (a: AnalyticsAccount): string => a.name.split(' - ')[0] || a.name;
const bar = (a: AnalyticsAccount, value: number): AccountBar => ({
  name: shortName(a),
  balance: value,
  positiveBalance: value >= 0 ? value : undefined,
  negativeBalance: value < 0 ? value : undefined,
  color: a.color || DEFAULT_ACCOUNT_COLOR,
});
const usedBar = (a: AnalyticsAccount, used: number): AccountBar => ({
  name: shortName(a),
  balance: used,
  positiveBalance: used > 0 ? used : 0,
  negativeBalance: 0,
  color: a.color || DEFAULT_ACCOUNT_COLOR,
});
const visible = (accounts: AnalyticsAccount[]): AnalyticsAccount[] => accounts.filter((a) => !a.ignored);
const usedOf = (a: AnalyticsAccount): number => (a.balance < 0 ? Math.abs(a.balance) : 0);

/** Saldo de cada conta (cartão só quando tem saldo a favor). */
export const accountBalanceBars = (accounts: AnalyticsAccount[]): AccountBar[] =>
  visible(accounts).filter((a) => a.type !== 'credit' || a.balance > 0).map((a) => bar(a, a.balance));

/** Saldo das contas de um tipo. */
export const balanceBarsOfType = (accounts: AnalyticsAccount[], type: AnalyticsAccount['type']): AccountBar[] =>
  visible(accounts).filter((a) => a.type === type).map((a) => bar(a, a.balance));

/** Crédito disponível no cartão: limite − usado + saldo a favor. */
export const creditAvailableBars = (accounts: AnalyticsAccount[]): AccountBar[] =>
  visible(accounts).filter((a) => a.type === 'credit').map((a) => {
    const surplus = a.balance > 0 ? a.balance : 0;
    return bar(a, (a.credit_limit ?? 0) - usedOf(a) + surplus);
  });

/** Cheque especial disponível na conta corrente: limite − usado. */
export const overdraftAvailableBars = (accounts: AnalyticsAccount[]): AccountBar[] =>
  visible(accounts).filter((a) => a.type === 'checking').map((a) => bar(a, (a.credit_limit ?? 0) - usedOf(a)));

/**
 * Limite usado (saldo negativo) por conta de um tipo. Inclui contas ignoradas
 * (comportamento original dos gráficos de limite usado).
 */
export const usedLimitBars = (accounts: AnalyticsAccount[], type: 'credit' | 'checking'): AccountBar[] =>
  accounts.filter((a) => a.type === type).map((a) => usedBar(a, usedOf(a)));

/** Config de cores do ChartContainer: nome -> { label, color }. */
export function chartConfigOf(items: { name: string; color: string }[]): Record<string, { label: string; color: string }> {
  return Object.fromEntries(items.map((i) => [i.name, { label: i.name, color: i.color }]));
}

/** O gráfico só aparece se algum valor for diferente de zero. */
export const hasNonZero = (items: { balance: number }[]): boolean => items.some((i) => i.balance !== 0);
