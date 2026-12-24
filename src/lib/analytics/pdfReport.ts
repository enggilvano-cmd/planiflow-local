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
import { formatCurrency } from '@/lib/formatters';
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

// ---------------------------------------------------------------------------
// Sistema visual (mm / pt)
// ---------------------------------------------------------------------------
type RGB = [number, number, number];
const INK: RGB = [18, 38, 58];        // #12263A texto (manual da marca)        // texto principal
const MUTED: RGB = [74, 91, 105];     // #4A5B69 texto de apoio   // rótulos e texto secundário
const HAIRLINE: RGB = [226, 232, 240];
const SURFACE: RGB = [248, 250, 252];
const BRAND: RGB = [15, 61, 102];     // #0F3D66 azul-noite
const INCOME: RGB = [21, 128, 61];    // tons escuros: legíveis impressos
const EXPENSE: RGB = [198, 40, 40];   // #C62828
const WARNING: RGB = [138, 83, 0];    // #8A5300
/** Para categorias cuja cor é uma variável CSS (não existe no PDF) */
const PALETTE: RGB[] = [
  [37, 99, 235], [22, 163, 74], [234, 88, 12], [220, 38, 38], [147, 51, 234],
  [8, 145, 178], [202, 138, 4], [219, 39, 119], [71, 85, 105], [101, 163, 13],
];

const WHITE: RGB = [255, 255, 255];
const GOLD: RGB = [255, 194, 75];         // #FFC24B dourado (só no símbolo)
const ON_NIGHT_MUTED: RGB = [195, 211, 224]; // #C3D3E0 apoio sobre azul-noite
const BAND_H = 25;                        // faixa azul-noite da capa (mm)

/**
 * Símbolo PlaniFlow (grade 100×100 do manual) com `size` mm de altura,
 * topo-esquerda em (x, y): eixo em L e barras brancas, a última dourada.
 */
function drawBrandSymbol(pdf: jsPDF, x: number, y: number, size: number): void {
  const s = size / 63; // a caixa do símbolo mede 63 unidades com o traço
  const px = (u: number) => x + (u - 19.5) * s;
  const py = (u: number) => y + (u - 18.5) * s;
  pdf.setLineCap('round');
  pdf.setLineJoin('round');
  pdf.setLineWidth(9 * s);
  pdf.setDrawColor(WHITE[0], WHITE[1], WHITE[2]);
  // L: desce, curva de raio 8 e segue para a direita
  const k = 8 * 0.5523;
  pdf.lines([[0, 46], [0, k, 8 - k, 8, 8, 8], [46, 0]], px(24), py(23), [s, s], 'S', false);
  pdf.line(px(41), py(52), px(41), py(61));
  pdf.line(px(57.5), py(28), px(57.5), py(61));
  pdf.setDrawColor(GOLD[0], GOLD[1], GOLD[2]);
  pdf.line(px(74), py(41), px(74), py(61));
  pdf.setLineCap('butt');
  pdf.setLineJoin('miter');
}

const PAGE_W = 210;
const PAGE_H = 297;
const MX = 16;                         // margem lateral
const CONTENT_W = PAGE_W - 2 * MX;
const RIGHT = PAGE_W - MX;
const BOTTOM = PAGE_H - 20;            // limite do conteúdo (rodapé abaixo)
const ROW_H = 7;

const ACCOUNT_TYPE_LABEL: Record<AnalyticsAccount['type'], string> = {
  checking: 'Conta corrente',
  savings: 'Poupança',
  investment: 'Investimento',
  meal_voucher: 'Vale refeição/alimentação',
  credit: 'Cartão de crédito',
};
const ACCOUNT_TYPE_ORDER: AnalyticsAccount['type'][] = ['checking', 'savings', 'investment', 'meal_voucher'];

export const money = (reais: number): string => formatCurrency(Math.round(reais * 100));

/** "#rrggbb", "#rgb", "rgb(r,g,b)" ou "hsl(h s% l%)"; o resto vira cor da paleta */
export function colorToRgb(color: string | undefined, index: number): RGB {
  const c = (color ?? '').trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c);
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split('').map((x) => x + x).join('') : hex[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(c);
  if (rgb) {return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];}
  const hsl = /^hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%/i.exec(c);
  if (hsl) {
    const h = Number(hsl[1]) / 360, s = Number(hsl[2]) / 100, l = Number(hsl[3]) / 100;
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const ch = (t: number) => {
      const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
      const v = x < 1 / 6 ? p + (q - p) * 6 * x : x < 1 / 2 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p;
      return Math.round(v * 255);
    };
    return [ch(h + 1 / 3), ch(h), ch(h - 1 / 3)];
  }
  return PALETTE[index % PALETTE.length];
}

/** Rótulo de eixo compacto: "R$ 12 mil", "R$ 1,2 mi" */
function axisMoney(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e6) {return `R$ ${(v / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mi`;}
  if (a >= 1e3) {return `R$ ${(v / 1e3).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil`;}
  return `R$ ${Math.round(v)}`;
}

/** Escala "redonda" para o eixo: topo e passo */
function niceScale(max: number, ticks = 4): { top: number; step: number } {
  if (max <= 0) {return { top: 1, step: 0.25 };}
  const raw = max / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  return { top: step * Math.ceil(max / step), step };
}

const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

// ---------------------------------------------------------------------------
// Renderização
// ---------------------------------------------------------------------------
export function renderAnalyticsReport(pdf: jsPDF, m: AnalyticsReportModel): void {
  let y = 0;

  const font = (size: number, style: 'normal' | 'bold' = 'normal', color: RGB = INK) => {
    pdf.setFont('helvetica', style);
    pdf.setFontSize(size);
    pdf.setTextColor(color[0], color[1], color[2]);
  };
  const fill = (c: RGB) => pdf.setFillColor(c[0], c[1], c[2]);
  const stroke = (c: RGB, w = 0.2) => { pdf.setDrawColor(c[0], c[1], c[2]); pdf.setLineWidth(w); };
  const hline = (x1: number, x2: number, yy: number, c: RGB = HAIRLINE, w = 0.2) => { stroke(c, w); pdf.line(x1, yy, x2, yy); };
  /** Corta com reticências para caber na largura (fonte atual) */
  const fit = (text: string, width: number): string => {
    if (pdf.getTextWidth(text) <= width) {return text;}
    let t = text;
    while (t.length > 1 && pdf.getTextWidth(`${t}…`) > width) {t = t.slice(0, -1);}
    return `${t.trimEnd()}…`;
  };
  const right = (text: string, x: number, yy: number) => pdf.text(text, x, yy, { align: 'right' });

  // Cabeçalho das páginas seguintes: discreto, só para situar
  const runningHeader = () => {
    font(8, 'bold', BRAND);
    pdf.text('PlaniFlow', MX, 12);
    font(8, 'normal', MUTED);
    pdf.text('Relatório Financeiro', MX + 21, 12);
    right(m.periodLabel, RIGHT, 12);
    hline(MX, RIGHT, 15);
    y = 24;
  };
  const newPage = () => { pdf.addPage(); runningHeader(); };
  /** Garante espaço; devolve true se abriu página nova */
  const ensure = (h: number): boolean => {
    if (y + h <= BOTTOM) {return false;}
    newPage();
    return true;
  };

  /**
   * Título de seção. `rows`: linhas da tabela que vem a seguir; tabelas curtas
   * vão inteiras para a próxima página em vez de deixar 1 ou 2 linhas soltas.
   */
  const sectionTitle = (title: string, subtitle?: string, rows = 0) => {
    const block = 7 + 6.5 + (rows + 1) * ROW_H;
    ensure(Math.max(26, block <= 110 ? block : 26)); // título nunca fica sozinho no pé da página
    fill(BRAND);
    pdf.rect(MX, y - 3.6, 1, 4.6, 'F');
    font(12, 'bold');
    pdf.text(title, MX + 3.5, y);
    if (subtitle) {
      font(8, 'normal', MUTED);
      right(subtitle, RIGHT, y);
    }
    y += 7;
  };

  // ---- 1. Capa (topo da página 1) ------------------------------------------
  // Faixa azul-noite com o logotipo, como no manual da marca (página 15)
  fill(BRAND);
  pdf.rect(0, 0, PAGE_W, BAND_H, 'F');
  drawBrandSymbol(pdf, MX, 8.5, 9);
  font(17, 'bold', WHITE);
  pdf.text('PlaniFlow', MX + 9 + 3.2, 15.9);
  font(8, 'normal', ON_NIGHT_MUTED);
  right('Emitido em', RIGHT, 11.5);
  font(8, 'bold', WHITE);
  right(format(m.generatedAt, "dd/MM/yyyy 'às' HH:mm"), RIGHT, 15.5);

  font(22, 'bold');
  pdf.text('Relatório Financeiro', MX, BAND_H + 14);
  font(12, 'normal', MUTED);
  pdf.text(m.periodLabel, MX, BAND_H + 21);
  y = BAND_H + 27;
  if (m.filters.length > 0) {
    font(8, 'normal', MUTED);
    const lines: string[] = pdf.splitTextToSize(`Filtros aplicados: ${m.filters.join('  ·  ')}`, CONTENT_W);
    pdf.text(lines, MX, y);
    y += lines.length * 3.6;
  }
  hline(MX, RIGHT, y, HAIRLINE, 0.3);
  y += 9;

  // ---- 2. Indicadores --------------------------------------------------------
  const { income, expenses } = m.totals;
  const result = income - expenses;
  const savingsRate = income > 0 ? (result / income) * 100 : null;
  const kpis: { label: string; value: string; color: RGB }[] = [
    { label: 'RECEITAS', value: money(income), color: INCOME },
    { label: 'DESPESAS', value: money(expenses), color: EXPENSE },
    { label: 'RESULTADO', value: money(result), color: result >= 0 ? INCOME : EXPENSE },
    {
      label: 'TAXA DE POUPANÇA',
      value: savingsRate === null ? '—' : `${savingsRate.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`,
      color: savingsRate !== null && savingsRate < 0 ? EXPENSE : INK,
    },
  ];
  const gap = 4;
  const tileW = (CONTENT_W - gap * 3) / 4;
  const tileH = 21;
  kpis.forEach((k, i) => {
    const x = MX + i * (tileW + gap);
    fill(SURFACE);
    pdf.roundedRect(x, y, tileW, tileH, 1.5, 1.5, 'F');
    fill(k.color);
    pdf.rect(x, y + 3, 0.9, tileH - 6, 'F');
    font(6.5, 'bold', MUTED);
    pdf.text(k.label, x + 4, y + 7, { charSpace: 0.3 });
    // valor: reduz a fonte até caber no cartão
    let size = 14;
    font(size, 'bold', k.color);
    while (size > 9 && pdf.getTextWidth(k.value) > tileW - 7) { size -= 0.5; pdf.setFontSize(size); }
    pdf.text(k.value, x + 4, y + 15.5);
  });
  y += tileH + 12;

  // ---- 3. Evolução mensal ----------------------------------------------------
  if (m.monthly.length >= 2) {
    sectionTitle('Evolução mensal', 'Receitas e despesas por mês');
    ensure(68);
    const legendY = y;
    [['Receitas', INCOME], ['Despesas', EXPENSE]].forEach(([label, c], i) => {
      const lx = RIGHT - 46 + i * 24;
      fill(c as RGB);
      pdf.rect(lx, legendY - 2.3, 2.6, 2.6, 'F');
      font(7.5, 'normal', MUTED);
      pdf.text(label as string, lx + 4, legendY);
    });
    y += 5;

    const chartH = 52;
    const axisW = 17;
    const plotX = MX + axisW;
    const plotW = CONTENT_W - axisW;
    const max = Math.max(...m.monthly.flatMap((p) => [p.receitas, p.despesas]));
    const { top, step } = niceScale(max);
    const yOf = (v: number) => y + chartH - (v / top) * chartH;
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
      pdf.text(p.month, cx, y + chartH + 4, { align: 'center' });
    });
    y += chartH + 11;

    // Tabela mês a mês
    const cols = { month: MX + 2, inc: MX + 72, exp: MX + 106, res: MX + 140, bal: RIGHT - 2 };
    const header = () => {
      font(6.5, 'bold', MUTED);
      pdf.text('MÊS', cols.month, y, { charSpace: 0.3 });
      right('RECEITAS', cols.inc, y);
      right('DESPESAS', cols.exp, y);
      right('RESULTADO', cols.res, y);
      right('SALDO NO FIM DO MÊS', cols.bal, y);
      hline(MX, RIGHT, y + 2);
      y += 6.5;
    };
    ensure(ROW_H * 3);
    header();
    m.monthly.forEach((p) => {
      if (ensure(ROW_H)) {header();}
      const r = p.receitas - p.despesas;
      font(8.5, 'normal');
      pdf.text(capitalize(p.month), cols.month, y);
      right(money(p.receitas), cols.inc, y);
      right(money(p.despesas), cols.exp, y);
      font(8.5, 'normal', r >= 0 ? INCOME : EXPENSE);
      right(money(r), cols.res, y);
      font(8.5, 'normal', p.saldo >= 0 ? INK : EXPENSE);
      right(money(p.saldo), cols.bal, y);
      hline(MX, RIGHT, y + 2.4);
      y += ROW_H;
    });
    if (ensure(ROW_H)) {header();}
    font(8.5, 'bold');
    pdf.text('Total', cols.month, y);
    right(money(income), cols.inc, y);
    right(money(expenses), cols.exp, y);
    font(8.5, 'bold', result >= 0 ? INCOME : EXPENSE);
    right(money(result), cols.res, y);
    y += 12;
  }

  // ---- 4. Categorias (barras horizontais + tabela) --------------------------
  /**
   * O gráfico da tela deixa de fora "Sem categoria"; o
   * indicador não. A diferença vira uma linha própria, para a tabela fechar com
   * o indicador, e os percentuais são sobre esse total.
   */
  const categorySection = (title: string, slices: CategorySlice[], total: number, otherLabel: string) => {
    const categorized = slices.reduce((s, r) => s + r.amount, 0);
    const other = total - categorized;
    const rows: (CategorySlice & { muted?: boolean })[] = other > 0.005
      ? [...slices, { category: otherLabel, amount: other, color: '', fill: '', percentage: 0, muted: true }]
      : slices;
    if (rows.length === 0 || total <= 0) {return;}
    sectionTitle(title, `${slices.length} ${slices.length === 1 ? 'categoria' : 'categorias'}`, rows.length);
    const nameW = 58;
    const barX = MX + nameW + 6;
    const barMaxW = 54;
    const valueX = RIGHT - 18;
    const pctX = RIGHT - 2;
    const maxAmount = Math.max(...rows.map((r) => r.amount));
    const header = (cont: boolean) => {
      if (cont) {
        font(8, 'normal', MUTED);
        pdf.text(`${title} (continuação)`, MX, y);
        y += 6;
      }
      font(6.5, 'bold', MUTED);
      pdf.text('CATEGORIA', MX + 2, y, { charSpace: 0.3 });
      right('VALOR', valueX, y);
      right('%', pctX, y);
      hline(MX, RIGHT, y + 2);
      y += 6.5;
    };
    ensure(ROW_H * 3);
    header(false);
    rows.forEach((r, i) => {
      if (ensure(ROW_H)) {header(true);}
      const c = r.muted ? HAIRLINE.map((v) => v - 40) as RGB : colorToRgb(r.fill || r.color, i);
      fill(c);
      pdf.circle(MX + 3, y - 1.1, 1.2, 'F');
      font(8.5, 'normal', r.muted ? MUTED : INK);
      pdf.text(fit(r.category, nameW - 6), MX + 6, y);
      fill(SURFACE);
      pdf.roundedRect(barX, y - 2.6, barMaxW, 3, 0.8, 0.8, 'F');
      fill(c);
      const w = maxAmount > 0 ? Math.max((r.amount / maxAmount) * barMaxW, 0.8) : 0;
      if (w > 0) {pdf.roundedRect(barX, y - 2.6, w, 3, 0.8, 0.8, 'F');}
      font(8.5, 'normal');
      right(money(r.amount), valueX, y);
      font(8.5, 'normal', MUTED);
      right(`${(r.amount / total * 100).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`, pctX, y);
      hline(MX, RIGHT, y + 2.4);
      y += ROW_H;
    });
    if (ensure(ROW_H)) {header(true);}
    font(8.5, 'bold');
    pdf.text('Total', MX + 6, y);
    right(money(total), valueX, y);
    font(8.5, 'bold', MUTED);
    right('100,0%', pctX, y);
    y += 12;
  };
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
      pdf.text('CONTA', MX + 2, y, { charSpace: 0.3 });
      pdf.text('TIPO', MX + 92, y, { charSpace: 0.3 });
      right('SALDO', RIGHT - 2, y);
      hline(MX, RIGHT, y + 2);
      y += 6.5;
    };
    ensure(ROW_H * 3);
    header();
    balances.forEach((a, i) => {
      if (ensure(ROW_H)) {header();}
      fill(colorToRgb(a.color, i));
      pdf.circle(MX + 3, y - 1.1, 1.2, 'F');
      font(8.5, 'normal');
      pdf.text(fit(a.name, 80), MX + 6, y);
      font(8.5, 'normal', MUTED);
      pdf.text(ACCOUNT_TYPE_LABEL[a.type], MX + 92, y);
      font(8.5, 'normal', a.balance < 0 ? EXPENSE : INK);
      right(money(a.balance), RIGHT - 2, y);
      hline(MX, RIGHT, y + 2.4);
      y += ROW_H;
    });
    if (ensure(ROW_H)) {header();}
    const total = balances.reduce((s, a) => s + a.balance, 0);
    font(8.5, 'bold');
    pdf.text('Total em contas', MX + 6, y);
    font(8.5, 'bold', total < 0 ? EXPENSE : INK);
    right(money(total), RIGHT - 2, y);
    y += 12;
  }

  /** Tabela de limite: cartões e cheque especial */
  const limitTable = (title: string, rows: { name: string; color: string; limit: number; used: number; available: number }[]) => {
    if (rows.length === 0) {return;}
    sectionTitle(title, undefined, rows.length);
    const cols = { limit: MX + 96, used: MX + 122, avail: MX + 148 };
    const header = () => {
      font(6.5, 'bold', MUTED);
      pdf.text('CONTA', MX + 2, y, { charSpace: 0.3 });
      right('LIMITE', cols.limit, y);
      right('USADO', cols.used, y);
      right('DISPONÍVEL', cols.avail, y);
      right('USO DO LIMITE', RIGHT - 2, y);
      hline(MX, RIGHT, y + 2);
      y += 6.5;
    };
    /** Barra e percentual de uso do limite */
    const usage = (limit: number, usedValue: number, weight: 'normal' | 'bold') => {
      const pct = limit > 0 ? (usedValue / limit) * 100 : 0;
      const barX = RIGHT - 28;
      fill(SURFACE);
      pdf.roundedRect(barX, y - 2.6, 14, 3, 0.8, 0.8, 'F');
      fill(pct >= 80 ? EXPENSE : pct >= 50 ? WARNING : BRAND);
      if (pct > 0) {pdf.roundedRect(barX, y - 2.6, Math.max(Math.min(pct, 100) / 100 * 14, 0.8), 3, 0.8, 0.8, 'F');}
      font(8, weight, MUTED);
      right(limit > 0 ? `${Math.round(pct)}%` : '—', RIGHT - 2, y);
    };
    ensure(ROW_H * 3);
    header();
    rows.forEach((r, i) => {
      if (ensure(ROW_H)) {header();}
      fill(colorToRgb(r.color, i));
      pdf.circle(MX + 3, y - 1.1, 1.2, 'F');
      font(8.5, 'normal');
      pdf.text(fit(r.name, 62), MX + 6, y);
      right(money(r.limit), cols.limit, y);
      font(8.5, 'normal', r.used > 0 ? EXPENSE : MUTED);
      right(money(r.used), cols.used, y);
      font(8.5, 'normal', r.available < 0 ? EXPENSE : INK);
      right(money(r.available), cols.avail, y);
      usage(r.limit, r.used, 'normal');
      hline(MX, RIGHT, y + 2.4);
      y += ROW_H;
    });
    // Total: soma das colunas; uso do limite consolidado
    if (ensure(ROW_H)) {header();}
    const tot = rows.reduce((t, r) => ({ limit: t.limit + r.limit, used: t.used + r.used, available: t.available + r.available }),
      { limit: 0, used: 0, available: 0 });
    font(8.5, 'bold');
    pdf.text('Total', MX + 6, y);
    right(money(tot.limit), cols.limit, y);
    font(8.5, 'bold', tot.used > 0 ? EXPENSE : MUTED);
    right(money(tot.used), cols.used, y);
    font(8.5, 'bold', tot.available < 0 ? EXPENSE : INK);
    right(money(tot.available), cols.avail, y);
    usage(tot.limit, tot.used, 'bold');
    y += 12;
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
  font(7, 'normal', MUTED);
  const noteLines = notes.map((n) => pdf.splitTextToSize(`•  ${n}`, CONTENT_W) as string[]);
  ensure(noteLines.reduce((h, l) => h + l.length * 3.3 + 0.8, 4));
  y += 2;
  font(7, 'normal', MUTED);
  noteLines.forEach((l) => { pdf.text(l, MX, y); y += l.length * 3.3 + 0.8; });

  // ---- 7. Rodapé em todas as páginas -------------------------------------------
  const pages = pdf.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    pdf.setPage(p);
    hline(MX, RIGHT, PAGE_H - 13);
    font(7, 'normal', MUTED);
    pdf.text(`Gerado pelo PlaniFlow em ${format(m.generatedAt, "dd/MM/yyyy 'às' HH:mm")}`, MX, PAGE_H - 8.5);
    right(`Página ${p} de ${pages}`, RIGHT, PAGE_H - 8.5);
  }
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
