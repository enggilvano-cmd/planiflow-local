/**
 * Previsto × realizado por categoria (cartões "Receitas/Despesas Previstas" do Início).
 * Valores em REAIS.
 */
import type { Category, Transaction } from '@/types';
import { toLocalDateString } from '@/lib/dateUtils';

/**
 * Previsto ultrapassado: o resto do mês fica com o sinal invertido (despesa
 * positiva ou receita negativa). Vale zero em qualquer soma, porque os
 * lançamentos que o ultrapassaram já contam pelo valor inteiro.
 * Mesma regra do servidor (get_dashboard_metrics / get_transactions_totals).
 */
export const isOverspentProvision = (t: { type: string; amount: number; is_provision?: boolean | null }): boolean =>
  !!t.is_provision && ((t.type === 'expense' && t.amount > 0) || (t.type === 'income' && t.amount < 0));

export interface ProvisionTotal {
  categoryId: string;
  categoryName: string;
  categoryColor: string;
  /** Soma dos previstos cadastrados no Planejamento para a categoria */
  provisioned: number;
  /** Lançamentos concluídos no período */
  completed: number;
  /** Lançamentos ainda pendentes: já ocupam o previsto, mas não foram realizados */
  pending: number;
  /** Quanto o realizado e o pendente, juntos, passam do previsto (0 se não passam) */
  over: number;
}

interface ProvisionInput {
  transactions: Transaction[];
  fixedTransactions: Transaction[];
  categories: Category[];
  type: 'income' | 'expense';
  dateFrom?: string;
  dateTo?: string;
}

export function provisionTotals({ transactions, fixedTransactions, categories, type, dateFrom, dateTo }: ProvisionInput): ProvisionTotal[] {
  const totals = new Map<string, ProvisionTotal>();

  // Só categorias com previsto cadastrado; dois previstos na mesma categoria se somam
  for (const t of fixedTransactions) {
    if (!t.is_provision || t.type !== type || !t.category_id) {continue;}
    const category = categories.find((c) => c.id === t.category_id);
    if (!category) {continue;}
    const row = totals.get(t.category_id) ?? {
      categoryId: t.category_id, categoryName: category.name, categoryColor: category.color, provisioned: 0, completed: 0, pending: 0, over: 0,
    };
    row.provisioned += Math.abs(t.amount);
    totals.set(t.category_id, row);
  }

  // Lançamentos reais do período. Fixos não consomem o previsto (mesma regra do banco)
  for (const t of transactions) {
    if (t.type !== type || t.is_provision || t.is_fixed || !t.category_id) {continue;}
    const date = typeof t.date === 'string' ? t.date : toLocalDateString(t.date);
    if ((dateFrom && date < dateFrom) || (dateTo && date > dateTo)) {continue;}
    const row = totals.get(t.category_id);
    if (!row) {continue;}
    row[t.status === 'completed' ? 'completed' : 'pending'] += Math.abs(t.amount);
  }

  for (const row of totals.values()) {
    row.over = Math.max(0, Math.round((row.completed + row.pending - row.provisioned) * 100) / 100);
  }

  return [...totals.values()].sort((a, b) => b.provisioned - a.provisioned);
}
