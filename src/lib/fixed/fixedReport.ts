/**
 * Relatório de Planejamento em PDF: gráficos primeiro, detalhamento no fim.
 * Usa os lançamentos como estão na tela (mesmos filtros; as tabelas seguem a
 * mesma ordem). Visual comum em lib/pdf/reportKit.
 *
 * Valores em REAIS.
 */
import type { jsPDF } from 'jspdf';
import { parseLocalDate, toLocalDateString } from '@/lib/dateUtils';
import type { CategorySlice } from '@/lib/analytics/analyticsData';
import { fixedStats, type FixedItem } from '@/lib/fixed/fixedView';
import {
  axisMoney, BRAND, CONTENT_W, EXPENSE, HAIRLINE, INCOME, INK, MUTED, MX, money, niceScale, RIGHT, ROW_H, startReport, SURFACE, WARNING, type RGB,
} from '@/lib/pdf/reportKit';

export const FIXED_REPORT_TITLE = 'Relatório de Planejamento';

export interface FixedReportModel {
  items: FixedItem[];
  categories: { id: string; name: string; color?: string | null }[];
  accounts: { id: string; name: string }[];
  /** Filtros ativos, ex.: "Conta: Itaú" */
  filters: string[];
  generatedAt: Date;
}

const plural = (n: number): string => `${n} ${n === 1 ? 'lançamento' : 'lançamentos'}`;
const total = (items: FixedItem[]): number => items.reduce((s, t) => s + Math.abs(Number(t.amount)), 0);

/** Soma por categoria, da maior para a menor; sem categoria fica de fora (o relatório mostra a diferença). */
export function fixedByCategory(items: FixedItem[], categories: FixedReportModel['categories']): CategorySlice[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const sums = new Map<string, number>();
  for (const t of items) {
    if (t.category_id && byId.has(t.category_id)) {
      sums.set(t.category_id, (sums.get(t.category_id) ?? 0) + Math.abs(Number(t.amount)));
    }
  }
  const all = total(items);
  return [...sums]
    .map(([id, amount]) => {
      const c = byId.get(id);
      return { category: c?.name ?? '', amount, color: c?.color ?? '', fill: c?.color ?? '', percentage: all > 0 ? (amount / all) * 100 : 0 };
    })
    .sort((a, b) => b.amount - a.amount);
}

/** Dourado do manual, mais escuro: parte "prevista" das despesas (validado ao lado do vermelho e do verde) */
const FORECAST: RGB = [232, 163, 61];
const LAST_DAY = 31;
const TOP_ROWS = 10;
/** Altura dos dois quadros do dia a dia (mm) */
const FLOW_H = 40;
const BALANCE_H = 32;
/** Fundos claros do saldo acumulado, acima e abaixo de zero */
const ABOVE_ZERO: RGB = [219, 230, 241];
const BELOW_ZERO: RGB = [250, 219, 217];

export interface DayFlow { day: number; income: number; expense: number; balance: number }

/** Entradas, saídas e saldo acumulado em cada dia do mês (1 a 31), começando em zero. */
export function fixedByDay(items: FixedItem[]): DayFlow[] {
  const days: DayFlow[] = Array.from({ length: LAST_DAY }, (_, i) => ({ day: i + 1, income: 0, expense: 0, balance: 0 }));
  for (const t of items) {
    const d = days[parseLocalDate(t.date).getDate() - 1];
    if (t.type === 'income') {d.income += Math.abs(Number(t.amount));}
    if (t.type === 'expense') {d.expense += Math.abs(Number(t.amount));}
  }
  let balance = 0;
  for (const d of days) {
    balance += d.income - d.expense;
    d.balance = Math.abs(balance) < 0.005 ? 0 : balance;
  }
  return days;
}

export interface RankedRow { label: string; amount: number; muted?: boolean }

/** As maiores linhas; o resto vira "Demais (n)", para a soma fechar. */
export function topRows(rows: RankedRow[], max = TOP_ROWS): RankedRow[] {
  const sorted = [...rows].sort((a, b) => b.amount - a.amount);
  if (sorted.length <= max) {return sorted;}
  const rest = sorted.slice(max - 1);
  return [...sorted.slice(0, max - 1), { label: `Demais (${rest.length})`, amount: rest.reduce((s, r) => s + r.amount, 0), muted: true }];
}

const percent = (part: number, whole: number): string =>
  `${(whole > 0 ? (part / whole) * 100 : 0).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;

export function renderFixedReport(pdf: jsPDF, m: FixedReportModel): void {
  const doc = startReport(pdf, {
    title: FIXED_REPORT_TITLE,
    periodLabel: 'Lançamentos fixos por mês',
    filters: m.filters,
    generatedAt: m.generatedAt,
  });
  const { font, fill, hline, fit, right, ensure, sectionTitle } = doc;

  const stats = fixedStats(m.items);
  doc.kpiTiles([
    { label: 'RECEITAS MENSAIS', value: money(stats.monthlyIncome), color: INCOME },
    { label: 'DESPESAS MENSAIS', value: money(stats.monthlyExpenses), color: EXPENSE },
    { label: 'SALDO MENSAL', value: money(stats.monthlyBalance), color: stats.monthlyBalance >= 0 ? INCOME : EXPENSE },
    { label: 'TOTAL DE FIXAS', value: String(stats.totalFixed), color: INK },
  ]);

  const categoryName = new Map(m.categories.map((c) => [c.id, c.name]));
  const accountName = new Map(m.accounts.map((a) => [a.id, a.name]));
  const cols = { day: MX + 2, desc: MX + 14, cat: MX + 78, acc: MX + 118, value: RIGHT - 2 };

  const itemsTable = (title: string, items: FixedItem[], color: RGB) => {
    if (items.length === 0) {return;}
    sectionTitle(title, plural(items.length), items.length);
    const header = (cont: boolean) => {
      if (cont) {
        font(8, 'normal', MUTED);
        pdf.text(`${title} (continuação)`, MX, doc.y);
        doc.y += 6;
      }
      font(6.5, 'bold', MUTED);
      pdf.text('DIA', cols.day, doc.y, { charSpace: 0.3 });
      pdf.text('DESCRIÇÃO', cols.desc, doc.y, { charSpace: 0.3 });
      pdf.text('CATEGORIA', cols.cat, doc.y, { charSpace: 0.3 });
      pdf.text('CONTA', cols.acc, doc.y, { charSpace: 0.3 });
      right('VALOR', cols.value, doc.y);
      hline(MX, RIGHT, doc.y + 2);
      doc.y += 6.5;
    };
    header(false);
    for (const t of items) {
      if (ensure(ROW_H)) {header(true);}
      font(8.5, 'normal', MUTED);
      pdf.text(String(parseLocalDate(t.date).getDate()), cols.day, doc.y);

      // "Previsto" fica ao lado do nome, que encurta para dar lugar
      const tag = t.is_provision ? 'Previsto' : '';
      font(7, 'bold', WARNING);
      const tagW = tag ? pdf.getTextWidth(tag) + 2 : 0;
      font(8.5, 'normal');
      const name = fit(t.description.trim(), cols.cat - cols.desc - 3 - tagW);
      pdf.text(name, cols.desc, doc.y);
      if (tag) {
        const x = cols.desc + pdf.getTextWidth(name) + 2;
        font(7, 'bold', WARNING);
        pdf.text(tag, x, doc.y);
      }

      font(8.5, 'normal', MUTED);
      pdf.text(fit((t.category_id && categoryName.get(t.category_id)) || '-', cols.acc - cols.cat - 3), cols.cat, doc.y);
      pdf.text(fit((t.account_id && accountName.get(t.account_id)) || '-', CONTENT_W - (cols.acc - MX) - 28), cols.acc, doc.y);
      font(8.5, 'normal');
      right(money(Math.abs(Number(t.amount))), cols.value, doc.y);
      hline(MX, RIGHT, doc.y + 2.4);
      doc.y += ROW_H;
    }
    if (ensure(ROW_H)) {header(true);}
    font(8.5, 'bold');
    pdf.text('Total por mês', cols.desc, doc.y);
    font(8.5, 'bold', color);
    right(money(total(items)), cols.value, doc.y);
    doc.y += 12;
  };

  const income = m.items.filter((t) => t.type === 'income');
  const expenses = m.items.filter((t) => t.type === 'expense');
  const totalIncome = stats.monthlyIncome;
  const totalExpenses = stats.monthlyExpenses;

  const legend = (x: number, yy: number, color: RGB, label: string, value = '') => {
    fill(color);
    pdf.rect(x, yy - 2.5, 2.8, 2.8, 'F');
    font(8, 'normal', MUTED);
    pdf.text(label, x + 4.5, yy);
    if (value) {
      const w = pdf.getTextWidth(label);
      font(8, 'bold');
      pdf.text(value, x + 4.5 + w + 1.8, yy);
    }
  };

  // ---- 1. Quanto das receitas já está comprometido ---------------------------
  const commitment = () => {
    if (totalIncome <= 0 || totalExpenses <= 0) {return;}
    const forecast = total(expenses.filter((t) => t.is_provision));
    const certain = totalExpenses - forecast;
    const left = totalIncome - totalExpenses;
    const whole = Math.max(totalIncome, totalExpenses);
    sectionTitle('Quanto das receitas já está comprometido');
    font(10, 'normal');
    pdf.text(left >= 0
      ? `As despesas fixas usam ${percent(totalExpenses, totalIncome)} das receitas fixas. Sobram ${money(left)} por mês.`
      : `As despesas fixas passam das receitas fixas em ${money(-left)} por mês.`, MX, doc.y);
    const forecastIncome = total(income.filter((t) => t.is_provision));
    if (forecastIncome > 0.005) {
      // receita prevista pode não entrar: mostra o resultado sem ela
      const without = Math.round((left - forecastIncome) * 100) / 100;
      const result = without === 0 ? 'não sobraria nada' : without > 0 ? `sobrariam ${money(without)}` : `faltariam ${money(-without)}`;
      doc.y += 5;
      font(8.5, 'bold', WARNING);
      pdf.text(`As receitas incluem ${money(forecastIncome)} previstos. Sem esse valor, ${result} por mês.`, MX, doc.y);
    }
    doc.y += 4.5;
    const parts = [
      { label: 'Contas certas', amount: certain, color: EXPENSE },
      { label: 'Valores previstos', amount: forecast, color: FORECAST },
      { label: 'Sobra', amount: Math.max(left, 0), color: INCOME },
    ].filter((p) => p.amount > 0.005);
    const gap = 0.7;
    const usable = CONTENT_W - gap * (parts.length - 1);
    let x = MX;
    parts.forEach((p) => {
      const w = (p.amount / whole) * usable;
      fill(p.color);
      pdf.rect(x, doc.y, w, 9, 'F');
      const label = percent(p.amount, totalIncome);
      font(8.5, 'bold', p.color === FORECAST ? INK : [255, 255, 255]);
      if (pdf.getTextWidth(label) + 4 < w) {pdf.text(label, x + w / 2, doc.y + 5.7, { align: 'center' });}
      x += w + gap;
    });
    if (left < 0) {
      // onde as receitas acabam
      const mark = MX + (totalIncome / whole) * CONTENT_W;
      fill(INK);
      pdf.rect(mark - 0.3, doc.y - 1.5, 0.6, 12, 'F');
    }
    doc.y += 14.5;
    parts.forEach((p, i) => legend(MX + i * (CONTENT_W / 3), doc.y, p.color, p.label, money(p.amount)));
    if (left < 0) {
      // ocupa o lugar da "Sobra", que não existe neste caso
      font(8, 'normal', MUTED);
      pdf.text('O traço marca onde as receitas acabam.', MX + (CONTENT_W / 3) * 2, doc.y);
    }
    doc.y += 12;
  };

  // ---- 2. Dia a dia -----------------------------------------------------------
  const days = fixedByDay(m.items);
  const lowest = days.reduce((a, d) => (d.balance < a.balance ? d : a));
  const dayChart = () => {
    if (m.items.length < 2 || totalIncome + totalExpenses <= 0) {return;} // sem valores não há escala
    ensure(FLOW_H + BALANCE_H + 42);
    sectionTitle('Entradas e saídas ao longo do mês', 'Por dia cadastrado');
    const plotX = MX + 17;
    const slot = (RIGHT - plotX) / LAST_DAY;
    const cx = (day: number) => plotX + slot * (day - 0.5);
    const hasLow = lowest.balance < -0.005;

    /** Grade e escala de um quadro; `pad` reserva espaço (mm) para os valores escritos */
    const panel = (height: number, max: number, min: number, padTop: number, padBottom: number) => {
      const y0 = doc.y;
      const yOf = (v: number) => y0 + padTop + ((max - v) / (max - min || 1)) * (height - padTop - padBottom);
      const { step } = niceScale(max - min);
      for (let k = Math.ceil(min / step - 1e-9); k <= Math.floor(max / step + 1e-9); k++) {
        const v = k * step;
        hline(plotX, RIGHT, yOf(v), HAIRLINE, 0.15);
        font(6.5, 'normal', MUTED);
        right(v < 0 ? `-${axisMoney(-v)}` : axisMoney(v), plotX - 2, yOf(v) + 0.8);
      }
      return yOf;
    };
    const dayNumbers = (y: number) => days.forEach((d) => {
      const mark = hasLow && d.day === lowest.day;
      font(6.5, mark ? 'bold' : 'normal', mark ? INK : MUTED);
      pdf.text(String(d.day), cx(d.day), y, { align: 'center' });
    });

    // Quadro 1: o que entra e o que sai em cada dia
    let lx = MX;
    if (totalIncome > 0) {legend(lx, doc.y, INCOME, 'Receitas'); lx += 24;}
    if (totalExpenses > 0) {legend(lx, doc.y, EXPENSE, 'Despesas');}
    font(7, 'normal', MUTED);
    right('Valores em reais, sem centavos', RIGHT, doc.y);
    doc.y += 3;
    const maxIn = Math.max(...days.map((d) => d.income));
    const maxOut = Math.max(...days.map((d) => d.expense));
    // espaço para os valores; em dobro se as barras mais altas são vizinhas (um dos valores se afasta)
    const room = (key: 'income' | 'expense', most: number) => {
      if (most <= 0) {return 1;}
      return days.some((d, i) => i > 0 && Math.min(d[key], days[i - 1][key]) > most * 0.7) ? 7.6 : 4;
    };
    const flowY = panel(FLOW_H, maxIn, -maxOut, room('income', maxIn), room('expense', maxOut));
    const barW = slot * 0.66;
    const bars = days.flatMap((d) => [
      { day: d.day, amount: d.income, up: true }, { day: d.day, amount: d.expense, up: false },
    ]).filter((b) => b.amount > 0.005);
    for (const b of bars) {
      const h = Math.max(Math.abs(flowY(b.amount) - flowY(0)), 0.5); // valores pequenos continuam visíveis
      fill(b.up ? INCOME : EXPENSE);
      pdf.rect(cx(b.day) - barW / 2, b.up ? flowY(0) - h : flowY(0), barW, h, 'F');
    }
    hline(plotX, RIGHT, flowY(0), MUTED, 0.25);
    // Valor escrito nas barras maiores; da maior para a menor; se encostar em outro, afasta uma linha ou fica sem
    const placed: { x1: number; x2: number; y: number }[] = [];
    for (const b of [...bars].sort((a, c) => c.amount - a.amount)) {
      if (b.amount < Math.max(maxIn, maxOut) * 0.05) {break;}
      font(6.5, 'bold');
      const text = Math.round(b.amount).toLocaleString('pt-BR');
      const w = pdf.getTextWidth(text);
      const x = Math.min(cx(b.day), RIGHT - w / 2);
      const y = b.up ? flowY(b.amount) - 1 : flowY(-b.amount) + 2.9;
      const x1 = x - w / 2 - 0.3;
      const x2 = x + w / 2 + 0.3;
      const free = [y, y + (b.up ? -2.6 : 2.6), y + (b.up ? -3.6 : 3.6)].find((yy) => yy > doc.y + 1.9 && yy < doc.y + FLOW_H
        && !placed.some((p) => Math.abs(p.y - yy) < 2.5 && p.x1 < x2 && x1 < p.x2));
      if (free === undefined) {continue;}
      placed.push({ x1, x2, y: free });
      pdf.text(text, x, free, { align: 'center' });
    }
    doc.y += FLOW_H + 3;
    dayNumbers(doc.y);
    doc.y += 9;

    // Quadro 2: como fica o saldo depois de cada dia
    hline(MX, MX + 5, doc.y - 1.1, BRAND, 0.7);
    font(8, 'normal', MUTED);
    pdf.text('Saldo acumulado (começa em zero)', MX + 7, doc.y);
    if (hasLow) {legend(MX + 62, doc.y, BELOW_ZERO, 'Abaixo de zero');}
    doc.y += 3;
    const balances = days.map((d) => d.balance);
    const balY = panel(BALANCE_H, Math.max(0, ...balances), Math.min(0, ...balances), 4, hasLow ? 5 : 1);
    // O saldo muda de uma vez no dia: degraus, em um traço só para não ter emendas
    const steps = (value: (b: number) => number): [number, number][] => [
      [plotX, balY(0)],
      ...balances.flatMap((b, i): [number, number][] => [[plotX + slot * i, balY(value(b))], [plotX + slot * (i + 1), balY(value(b))]]),
    ];
    const path = (points: [number, number][], style: 'F' | 'S') => {
      const moves = points.slice(1).map(([x, y], i) => [x - points[i][0], y - points[i][1]]);
      pdf.lines(moves, points[0][0], points[0][1], [1, 1], style, style === 'F');
    };
    const area = (value: (b: number) => number, color: RGB) => { fill(color); path([...steps(value), [RIGHT, balY(0)]], 'F'); };
    area((b) => Math.max(b, 0), ABOVE_ZERO);
    area((b) => Math.min(b, 0), BELOW_ZERO);
    hline(plotX, RIGHT, balY(0), MUTED, 0.25);
    pdf.setDrawColor(BRAND[0], BRAND[1], BRAND[2]);
    pdf.setLineWidth(0.6);
    path(steps((b) => b), 'S');
    if (hasLow) {
      const x = cx(lowest.day);
      const y = balY(lowest.balance);
      fill(BRAND);
      pdf.circle(x, y, 1, 'F');
      font(7.5, 'bold', EXPENSE);
      const text = `Dia ${lowest.day}: ${money(lowest.balance)}`;
      const half = pdf.getTextWidth(text) / 2;
      pdf.text(text, Math.min(Math.max(x, plotX + half), RIGHT - half), y + 4, { align: 'center' }); // nada passa abaixo do ponto mais baixo
    }
    const end = balances[LAST_DAY - 1];
    if (Math.max(...balances.slice(-5)) <= end + 0.005) { // só quando a linha não passa por cima do texto
      font(7.5, 'bold');
      right(`Fim do mês: ${money(end)}`, RIGHT, balY(Math.max(end, 0)) - 1.4);
    }
    doc.y += BALANCE_H + 3;
    dayNumbers(doc.y);
    doc.y += 9;
  };

  // ---- 3. Destaques -----------------------------------------------------------
  const highlights = () => {
    if (totalExpenses <= 0) {return;}
    const sorted = [...expenses].sort((a, b) => Math.abs(Number(b.amount)) - Math.abs(Number(a.amount)));
    const cards: { title: string; value: string; detail: string }[] = [];
    if (totalIncome > 0 && lowest.balance < 0) {
      cards.push({ title: `Ponto mais baixo: dia ${lowest.day}`, value: money(lowest.balance), detail: 'Menor saldo acumulado do mês' });
    }
    const biggest = Math.abs(Number(sorted[0].amount));
    const tied = sorted.filter((t) => Math.abs(Number(t.amount)) === biggest).length;
    cards.push({ title: 'Maior despesa fixa', value: money(biggest), detail: tied > 1 ? `${tied} despesas com este valor` : sorted[0].description });
    if (sorted.length > 5) {
      const top5 = total(sorted.slice(0, 5));
      cards.push({ title: 'As 5 maiores despesas', value: money(top5), detail: `${percent(top5, totalExpenses)} de todas as despesas fixas` });
    }
    ensure(23);
    const gap = 4;
    const w = (CONTENT_W - gap * 2) / 3;
    cards.forEach((c, i) => {
      const x = MX + i * (w + gap);
      fill(SURFACE);
      pdf.roundedRect(x, doc.y, w, 23, 1.5, 1.5, 'F');
      font(8, 'normal', MUTED);
      pdf.text(fit(c.title, w - 8), x + 4, doc.y + 6);
      font(13, 'bold');
      pdf.text(c.value, x + 4, doc.y + 13);
      font(7.5, 'normal', MUTED);
      pdf.text(fit(c.detail, w - 8), x + 4, doc.y + 18.8);
    });
    doc.y += 23 + 12;
  };

  // ---- 4. Maiores despesas e contas, lado a lado --------------------------------
  const rankings = () => {
    if (expenses.length < 2 || totalExpenses <= 0) {return;}
    const byAccount = new Map<string, number>();
    for (const t of expenses) {
      const name = (t.account_id && accountName.get(t.account_id)) || 'Conta não encontrada';
      byAccount.set(name, (byAccount.get(name) ?? 0) + Math.abs(Number(t.amount)));
    }
    const left = topRows(expenses.map((t) => ({ label: t.description.trim(), amount: Math.abs(Number(t.amount)) })));
    const rightRows = topRows([...byAccount].map(([label, amount]) => ({ label, amount })));
    const lineH = 9.2;
    ensure(8 + Math.max(left.length, rightRows.length) * lineH);
    const gap = 10;
    const w = (CONTENT_W - gap) / 2;
    const y0 = doc.y;
    const column = (title: string, rows: RankedRow[], x: number) => {
      fill(BRAND);
      pdf.rect(x, y0 - 3.6, 1, 4.6, 'F');
      font(12, 'bold');
      pdf.text(title, x + 3.5, y0);
      const max = Math.max(...rows.filter((r) => !r.muted).map((r) => r.amount));
      rows.forEach((r, i) => {
        const yy = y0 + 8.5 + i * lineH;
        font(8.5, 'bold');
        const value = money(r.amount);
        const valueW = pdf.getTextWidth(value);
        right(value, x + w, yy);
        font(8.5, 'normal', r.muted ? MUTED : INK);
        pdf.text(fit(r.label, w - valueW - 4), x, yy);
        if (r.muted) {return;} // soma de várias: uma barra aqui pareceria a maior de todas
        fill(SURFACE);
        pdf.roundedRect(x, yy + 1.5, w, 2.6, 0.8, 0.8, 'F');
        fill(EXPENSE);
        pdf.roundedRect(x, yy + 1.5, Math.max((r.amount / max) * w, 1.6), 2.6, 0.8, 0.8, 'F');
      });
    };
    column('Maiores despesas', left, MX);
    column('Despesas por conta', rightRows, MX + w + gap);
    doc.y = y0 + 8.5 + Math.max(left.length, rightRows.length) * lineH + 8;
  };

  commitment();
  dayChart();
  highlights();
  doc.categorySection('Despesas por categoria', fixedByCategory(expenses, m.categories), totalExpenses, 'Sem categoria');
  rankings();

  // Detalhamento: as tabelas começam em página própria quando há gráficos antes
  if (m.items.length > 1) {doc.newPage();}
  itemsTable('Receitas fixas', income, INCOME);
  itemsTable('Despesas fixas', expenses, EXPENSE);

  doc.notesSection([
    'O saldo acumulado considera só os lançamentos fixos e começa o mês em zero: não inclui o saldo das contas. Compras no cartão aparecem no dia cadastrado, não no vencimento da fatura.',
    'Os valores são os cadastrados no Planejamento. Um mês já gerado e alterado em Lançamentos pode ter valor diferente.',
    ...(m.items.some((t) => t.is_provision) ? ['"Previsto" é uma estimativa de gasto ou de receita para o mês, não uma conta com valor certo.'] : []),
  ]);
  doc.finish();
}

export const fixedReportFileName = (date: Date): string => `Planejamento_PlaniFlow_${toLocalDateString(date)}.pdf`;
