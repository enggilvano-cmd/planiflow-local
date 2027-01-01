/**
 * Relatório financeiro em PDF (página Análises).
 *
 * Desenhado em vetor a partir dos DADOS, não de capturas da tela:
 * - texto nítido, selecionável e pesquisável;
 * - mesmo resultado em qualquer aparelho e no tema escuro (antes o PDF saía
 *   com cartões pretos e, no celular, os cartões invadiam o rodapé);
 * - tabelas quebram de página linha a linha, repetindo o cabeçalho.
 *
 * Valores de entrada em REAIS (inclusive o limite das contas, credit_limit).
 */
import type { jsPDF } from 'jspdf';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { axisMoney, colorToRgb, CONTENT_W, EXPENSE, BRAND, HAIRLINE, INCOME, INK, MUTED, MX, money, niceScale, RIGHT, ROW_H, startReport, SURFACE, WARNING, type ReportKpi, type RGB } from '@/lib/pdf/reportKit';
export { colorToRgb, money } from '@/lib/pdf/reportKit';
import type { AnalyticsAccount, CategorySlice, MonthlyPoint } from '@/lib/analytics/analyticsData';

export interface AnalyticsReportModel {
  /** "Dezembro de 2026", "01/01/2026 a 31/03/2026", "Todo o período" */
  periodLabel: string;
  /** Filtros ativos além do período, ex.: "Conta: Itaú" */
  filters: string[];
  generatedAt: Date;
  totals: { income: number; expenses: number };
  monthly: MonthlyPoint[];
  expenses: CategorySlice[];
  income: CategorySlice[];
  accounts: AnalyticsAccount[];
}

const ACCOUNT_TYPE_LABEL: Record<AnalyticsAccount['type'], string> = {
  checking: 'Conta corrente',
  savings: 'Poupança',
  investment: 'Investimento',
  meal_voucher: 'Vale refeição/alimentação',
  credit: 'Cartão de crédito',
};
const ACCOUNT_TYPE_ORDER: AnalyticsAccount['type'][] = ['checking', 'savings', 'investment', 'meal_voucher'];

const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

// ---------------------------------------------------------------------------
// Renderização
// ---------------------------------------------------------------------------
export function renderAnalyticsReport(pdf: jsPDF, m: AnalyticsReportModel): void {
  // ---- 1. Capa (topo da página 1) ------------------------------------------
  const doc = startReport(pdf, { title: 'Relatório Financeiro', periodLabel: m.periodLabel, filters: m.filters, generatedAt: m.generatedAt });
  const { font, fill, hline, fit, right, ensure, sectionTitle, kpiTiles, categorySection, notesSection, finish } = doc;

  // ---- 2. Indicadores --------------------------------------------------------
  const { income, expenses } = m.totals;
  const result = income - expenses;
  const savingsRate = income > 0 ? (result / income) * 100 : null;
  const kpis: ReportKpi[] = [
    { label: 'RECEITAS', value: money(income), color: INCOME },
    { label: 'DESPESAS', value: money(expenses), color: EXPENSE },
    { label: 'RESULTADO', value: money(result), color: result >= 0 ? INCOME : EXPENSE },
    {
      label: 'TAXA DE POUPANÇA',
      value: savingsRate === null ? '—' : `${savingsRate.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`,
      color: savingsRate !== null && savingsRate < 0 ? EXPENSE : INK,
    },
  ];
  kpiTiles(kpis);

  // ---- 3. Evolução mensal ----------------------------------------------------
  if (m.monthly.length >= 2) {
    sectionTitle('Evolução mensal', 'Receitas e despesas por mês');
    ensure(68);
    const legendY = doc.y;
    [['Receitas', INCOME], ['Despesas', EXPENSE]].forEach(([label, c], i) => {
      const lx = RIGHT - 46 + i * 24;
      fill(c as RGB);
      pdf.rect(lx, legendY - 2.3, 2.6, 2.6, 'F');
      font(7.5, 'normal', MUTED);
      pdf.text(label as string, lx + 4, legendY);
    });
    doc.y += 5;

    const chartH = 52;
    const axisW = 17;
    const plotX = MX + axisW;
    const plotW = CONTENT_W - axisW;
    const max = Math.max(...m.monthly.flatMap((p) => [p.receitas, p.despesas]));
    const { top, step } = niceScale(max);
    const yOf = (v: number) => doc.y + chartH - (v / top) * chartH;
    for (let v = 0; v <= top + 1e-9; v += step) {
      hline(plotX, RIGHT, yOf(v), v === 0 ? MUTED : HAIRLINE, v === 0 ? 0.25 : 0.15);
      font(6.5, 'normal', MUTED);
      right(axisMoney(v), plotX - 2, yOf(v) + 1);
    }
    const groupW = plotW / m.monthly.length;
    const barW = Math.min(groupW * 0.3, 6);
    m.monthly.forEach((p, i) => {
      const cx = plotX + groupW * i + groupW / 2;
      fill(INCOME);
      if (p.receitas > 0) {pdf.rect(cx - barW - 0.3, yOf(p.receitas), barW, yOf(0) - yOf(p.receitas), 'F');}
      fill(EXPENSE);
      if (p.despesas > 0) {pdf.rect(cx + 0.3, yOf(p.despesas), barW, yOf(0) - yOf(p.despesas), 'F');}
      font(6.5, 'normal', MUTED);
      pdf.text(p.month, cx, doc.y + chartH + 4, { align: 'center' });
    });
    doc.y += chartH + 11;

    // Tabela mês a mês
    const cols = { month: MX + 2, inc: MX + 72, exp: MX + 106, res: MX + 140, bal: RIGHT - 2 };
    const header = () => {
      font(6.5, 'bold', MUTED);
      pdf.text('MÊS', cols.month, doc.y, { charSpace: 0.3 });
      right('RECEITAS', cols.inc, doc.y);
      right('DESPESAS', cols.exp, doc.y);
      right('RESULTADO', cols.res, doc.y);
      right('SALDO NO FIM DO MÊS', cols.bal, doc.y);
      hline(MX, RIGHT, doc.y + 2);
      doc.y += 6.5;
    };
    ensure(ROW_H * 3);
    header();
    m.monthly.forEach((p) => {
      if (ensure(ROW_H)) {header();}
      const r = p.receitas - p.despesas;
      font(8.5, 'normal');
      pdf.text(capitalize(p.month), cols.month, doc.y);
      right(money(p.receitas), cols.inc, doc.y);
      right(money(p.despesas), cols.exp, doc.y);
      font(8.5, 'normal', r >= 0 ? INCOME : EXPENSE);
      right(money(r), cols.res, doc.y);
      font(8.5, 'normal', p.saldo >= 0 ? INK : EXPENSE);
      right(money(p.saldo), cols.bal, doc.y);
      hline(MX, RIGHT, doc.y + 2.4);
      doc.y += ROW_H;
    });
    if (ensure(ROW_H)) {header();}
    font(8.5, 'bold');
    pdf.text('Total', cols.month, doc.y);
    right(money(income), cols.inc, doc.y);
    right(money(expenses), cols.exp, doc.y);
    font(8.5, 'bold', result >= 0 ? INCOME : EXPENSE);
    right(money(result), cols.res, doc.y);
    doc.y += 12;
  }

  // ---- 4. Categorias (barras horizontais + tabela) --------------------------
  categorySection('Despesas por categoria', m.expenses, expenses, 'Sem categoria');
  categorySection('Receitas por categoria', m.income, income, 'Sem categoria');

  // ---- 5. Contas ---------------------------------------------------------------
  const visible = m.accounts.filter((a) => !a.ignored);
  const used = (a: AnalyticsAccount) => (a.balance < 0 ? Math.abs(a.balance) : 0);

  const balances = visible
    .filter((a) => a.type !== 'credit')
    .sort((a, b) => ACCOUNT_TYPE_ORDER.indexOf(a.type) - ACCOUNT_TYPE_ORDER.indexOf(b.type) || a.name.localeCompare(b.name, 'pt-BR'));
  if (balances.length > 0) {
    sectionTitle('Saldos das contas', 'Posição atual', balances.length);
    const header = () => {
      font(6.5, 'bold', MUTED);
      pdf.text('CONTA', MX + 2, doc.y, { charSpace: 0.3 });
      pdf.text('TIPO', MX + 92, doc.y, { charSpace: 0.3 });
      right('SALDO', RIGHT - 2, doc.y);
      hline(MX, RIGHT, doc.y + 2);
      doc.y += 6.5;
    };
    ensure(ROW_H * 3);
    header();
    balances.forEach((a, i) => {
      if (ensure(ROW_H)) {header();}
      fill(colorToRgb(a.color, i));
      pdf.circle(MX + 3, doc.y - 1.1, 1.2, 'F');
      font(8.5, 'normal');
      pdf.text(fit(a.name, 80), MX + 6, doc.y);
      font(8.5, 'normal', MUTED);
      pdf.text(ACCOUNT_TYPE_LABEL[a.type], MX + 92, doc.y);
      font(8.5, 'normal', a.balance < 0 ? EXPENSE : INK);
      right(money(a.balance), RIGHT - 2, doc.y);
      hline(MX, RIGHT, doc.y + 2.4);
      doc.y += ROW_H;
    });
    if (ensure(ROW_H)) {header();}
    const total = balances.reduce((s, a) => s + a.balance, 0);
    font(8.5, 'bold');
    pdf.text('Total em contas', MX + 6, doc.y);
    font(8.5, 'bold', total < 0 ? EXPENSE : INK);
    right(money(total), RIGHT - 2, doc.y);
    doc.y += 12;
  }

  /** Tabela de limite: cartões e cheque especial */
  const limitTable = (title: string, rows: { name: string; color: string; limit: number; used: number; available: number }[]) => {
    if (rows.length === 0) {return;}
    sectionTitle(title, undefined, rows.length);
    const cols = { limit: MX + 96, used: MX + 122, avail: MX + 148 };
    const header = () => {
      font(6.5, 'bold', MUTED);
      pdf.text('CONTA', MX + 2, doc.y, { charSpace: 0.3 });
      right('LIMITE', cols.limit, doc.y);
      right('USADO', cols.used, doc.y);
      right('DISPONÍVEL', cols.avail, doc.y);
      right('USO DO LIMITE', RIGHT - 2, doc.y);
      hline(MX, RIGHT, doc.y + 2);
      doc.y += 6.5;
    };
    /** Barra e percentual de uso do limite */
    const usage = (limit: number, usedValue: number, weight: 'normal' | 'bold') => {
      const pct = limit > 0 ? (usedValue / limit) * 100 : 0;
      const barX = RIGHT - 28;
      fill(SURFACE);
      pdf.roundedRect(barX, doc.y - 2.6, 14, 3, 0.8, 0.8, 'F');
      fill(pct >= 80 ? EXPENSE : pct >= 50 ? WARNING : BRAND);
      if (pct > 0) {pdf.roundedRect(barX, doc.y - 2.6, Math.max(Math.min(pct, 100) / 100 * 14, 0.8), 3, 0.8, 0.8, 'F');}
      font(8, weight, MUTED);
      right(limit > 0 ? `${Math.round(pct)}%` : '—', RIGHT - 2, doc.y);
    };
    ensure(ROW_H * 3);
    header();
    rows.forEach((r, i) => {
      if (ensure(ROW_H)) {header();}
      fill(colorToRgb(r.color, i));
      pdf.circle(MX + 3, doc.y - 1.1, 1.2, 'F');
      font(8.5, 'normal');
      pdf.text(fit(r.name, 62), MX + 6, doc.y);
      right(money(r.limit), cols.limit, doc.y);
      font(8.5, 'normal', r.used > 0 ? EXPENSE : MUTED);
      right(money(r.used), cols.used, doc.y);
      font(8.5, 'normal', r.available < 0 ? EXPENSE : INK);
      right(money(r.available), cols.avail, doc.y);
      usage(r.limit, r.used, 'normal');
      hline(MX, RIGHT, doc.y + 2.4);
      doc.y += ROW_H;
    });
    // Total: soma das colunas; uso do limite consolidado
    if (ensure(ROW_H)) {header();}
    const tot = rows.reduce((t, r) => ({ limit: t.limit + r.limit, used: t.used + r.used, available: t.available + r.available }),
      { limit: 0, used: 0, available: 0 });
    font(8.5, 'bold');
    pdf.text('Total', MX + 6, doc.y);
    right(money(tot.limit), cols.limit, doc.y);
    font(8.5, 'bold', tot.used > 0 ? EXPENSE : MUTED);
    right(money(tot.used), cols.used, doc.y);
    font(8.5, 'bold', tot.available < 0 ? EXPENSE : INK);
    right(money(tot.available), cols.avail, doc.y);
    usage(tot.limit, tot.used, 'bold');
    doc.y += 12;
  };

  limitTable('Cartões de crédito', visible.filter((a) => a.type === 'credit').map((a) => {
    const limit = a.credit_limit ?? 0;
    const surplus = a.balance > 0 ? a.balance : 0;
    return { name: a.name, color: a.color, limit, used: used(a), available: limit - used(a) + surplus };
  }));
  limitTable('Cheque especial', visible.filter((a) => a.type === 'checking' && (a.credit_limit ?? 0) > 0).map((a) => {
    const limit = a.credit_limit ?? 0;
    return { name: a.name, color: a.color, limit, used: used(a), available: limit - used(a) };
  }));

  // ---- 6. Notas ------------------------------------------------------------------
  const notes = [
    'Transferências entre contas e pagamentos de fatura de cartão não entram em receitas e despesas: a compra já é contada no cartão.',
    'O saldo no fim do mês considera todos os lançamentos, independentemente dos filtros.',
    'Saldos e limites das contas refletem a posição na data de emissão.',
  ];
  notesSection(notes);

  // ---- 7. Rodapé em todas as páginas -------------------------------------------
  finish();
}

// ---------------------------------------------------------------------------
// Período e nome do arquivo
// ---------------------------------------------------------------------------
export interface ReportPeriodInput {
  dateFilter: 'all' | 'current_month' | 'month_picker' | 'custom';
  selectedMonth: Date;
  customStartDate?: Date;
  customEndDate?: Date;
  now?: Date;
}

export function reportPeriod(p: ReportPeriodInput): { label: string; slug: string } {
  const now = p.now ?? new Date();
  const month = (d: Date) => ({
    label: capitalize(format(d, "MMMM 'de' yyyy", { locale: ptBR })),
    slug: format(d, 'yyyy-MM'),
  });
  switch (p.dateFilter) {
    case 'current_month': return month(now);
    case 'month_picker': return month(p.selectedMonth);
    case 'custom':
      if (p.customStartDate && p.customEndDate) {
        return {
          label: `${format(p.customStartDate, 'dd/MM/yyyy')} a ${format(p.customEndDate, 'dd/MM/yyyy')}`,
          slug: `${format(p.customStartDate, 'yyyy-MM-dd')}_a_${format(p.customEndDate, 'yyyy-MM-dd')}`,
        };
      }
      return { label: 'Período personalizado', slug: 'personalizado' };
    default:
      return { label: 'Todo o período', slug: 'completo' };
  }
}

export const reportFileName = (slug: string): string => `Relatorio_PlaniFlow_${slug}.pdf`;
