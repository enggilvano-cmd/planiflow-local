/**
 * Planejamento (transações fixas): regras PURAS da tela, sem React e sem rede.
 * Extraído de FixedTransactionsPage (auditoria, item 23) sem mudar o resultado.
 * Valores em REAIS.
 */
import { formatBRNumber } from '@/lib/formatters';
import { parseLocalDate, toLocalDateString } from '@/lib/dateUtils';

export interface FixedItem {
  id: string;
  description: string;
  amount: number;
  date: Date | string;
  type: string;
  category_id?: string | null;
  account_id?: string | null;
  is_provision?: boolean | null;
  invoice_month?: string | null;
  account?: { name?: string } | null;
  category?: { name?: string } | null;
}

export interface FixedFilterValues {
  searchTerm: string;
  filterType: 'all' | 'income' | 'expense';
  categoryId: string;
  accountId: string;
  /** "all" | "true" | "false" */
  isProvision: string;
  sortBy: 'data' | 'valor';
}

/**
 * Busca por descrição OU valor. Valor aceita vírgula; "+" só positivos e
 * "-" só negativos (comportamento original).
 */
export function matchesFixedSearch(t: Pick<FixedItem, 'description' | 'amount'>, searchTerm: string): boolean {
  if (!searchTerm) {return true;}
  if (t.description.toLowerCase().includes(searchTerm.toLowerCase())) {return true;}

  const searchAmount = searchTerm.replace(',', '.');
  if (isNaN(parseFloat(searchAmount))) {return false;}
  const amountStr = t.amount.toFixed(2);
  if (searchTerm.includes('+')) {
    return t.amount >= 0 && amountStr.includes(searchAmount.replace('+', '').replace('-', ''));
  }
  if (searchTerm.includes('-')) {
    return t.amount < 0 && amountStr.includes(searchAmount);
  }
  return amountStr.includes(searchAmount) || t.amount.toString().includes(searchAmount);
}

const dayOfMonth = (d: Date | string): number => (typeof d === 'string' ? parseLocalDate(d) : d).getDate();

/**
 * Filtra por busca, tipo, categoria, conta e provisão e ordena por valor ou
 * pelo DIA do mês (ignorando mês e ano). Não altera a lista recebida.
 */
export function filterAndSortFixed<T extends FixedItem>(list: T[], f: FixedFilterValues, sortOrder: 'asc' | 'desc'): T[] {
  const result = list.filter((t) =>
    matchesFixedSearch(t, f.searchTerm)
    && (f.filterType === 'all' || t.type === f.filterType)
    && (f.categoryId === 'all' || t.category_id === f.categoryId)
    && (f.accountId === 'all' || t.account_id === f.accountId)
    && (f.isProvision === 'all' || (f.isProvision === 'true' ? Boolean(t.is_provision) : !t.is_provision)),
  );
  const direction = sortOrder === 'asc' ? 1 : -1;
  return result.sort((a, b) => (f.sortBy === 'valor'
    ? (a.amount - b.amount) * direction
    : (dayOfMonth(a.date) - dayOfMonth(b.date)) * direction));
}

export interface FixedStats {
  totalFixed: number;
  monthlyIncome: number;
  monthlyExpenses: number;
  monthlyBalance: number;
}

export function fixedStats(list: Pick<FixedItem, 'type' | 'amount'>[]): FixedStats {
  const sum = (type: string): number => list.filter((t) => t.type === type).reduce((s, t) => s + Math.abs(Number(t.amount)), 0);
  const monthlyIncome = sum('income');
  const monthlyExpenses = sum('expense');
  return { totalFixed: list.length, monthlyIncome, monthlyExpenses, monthlyBalance: monthlyIncome - monthlyExpenses };
}

/**
 * Só os campos que mudaram numa edição. A data é comparada pelo dia
 * (texto x Date não conta como mudança); categoria só vai se tiver valor.
 */
export function changedFields(original: FixedItem, edited: FixedItem): Record<string, unknown> {
  const updates: Record<string, unknown> = {};
  if (edited.description !== original.description) {updates.description = edited.description;}
  if (edited.amount !== original.amount) {updates.amount = edited.amount;}
  if (edited.type !== original.type) {updates.type = edited.type;}
  if (edited.category_id !== original.category_id && edited.category_id) {updates.category_id = edited.category_id;}
  if (edited.account_id !== original.account_id) {updates.account_id = edited.account_id;}
  if (toLocalDateString(edited.date) !== toLocalDateString(original.date)) {updates.date = edited.date;}
  // null, undefined e '' são todos "sem mês": antes contavam como mudança e
  // salvar sem alterar nada regravava a série
  if ((edited.invoice_month || null) !== (original.invoice_month || null)) {
    updates.invoice_month = edited.invoice_month || undefined;
    updates.invoice_month_overridden = Boolean(edited.invoice_month);
  }
  if (edited.is_provision !== undefined && Boolean(edited.is_provision) !== Boolean(original.is_provision)) {
    updates.is_provision = Boolean(edited.is_provision);
  }
  return updates;
}

/** Dia do vencimento (1 a 31) no mês da data, limitado ao último dia do mês. */
export function dateWithDay(date: Date | string, day: number): string {
  const d = parseLocalDate(date);
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  return toLocalDateString(new Date(d.getFullYear(), d.getMonth(), Math.min(day, lastDay)));
}

/** Atualizações para a série: data vira "AAAA-MM-DD" local. */
export function toSeriesUpdates(updates: Record<string, unknown>): Record<string, unknown> {
  const out = { ...updates };
  if (out.date) {out.date = toLocalDateString(out.date as Date | string);}
  return out;
}

/** Linhas da planilha exportada (mesmas colunas aceitas pela importação). */
export function buildFixedExportRows(
  list: FixedItem[],
  accounts: { id: string; name: string }[],
  pendingCounts: Map<string, number>,
): Record<string, string | number>[] {
  return list.map((t) => {
    const account = t.account || accounts.find((a) => a.id === t.account_id);
    const dateStr = typeof t.date === 'string' ? t.date : toLocalDateString(t.date);
    return {
      Descrição: t.description,
      Valor: formatBRNumber(Math.abs(t.amount)),
      Tipo: t.type === 'income' ? 'Receita' : 'Despesa',
      Conta: account?.name || '',
      Categoria: t.category?.name || '',
      'Dia do Mês': parseInt(dateStr.split('-')[2], 10),
      'Meses Gerados': pendingCounts.get(t.id) || 0,
      'Valor previsto': t.is_provision ? 'Sim' : 'Não',
    };
  });
}
