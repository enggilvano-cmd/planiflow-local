/**
 * Base visual dos relatórios em PDF (Análises e Planejamento): capa da marca,
 * indicadores, títulos de seção, tabela por categoria, notas e rodapé.
 * Extraída de analytics/pdfReport.ts sem mudar o resultado.
 *
 * Valores em REAIS.
 */
import type { jsPDF } from 'jspdf';
import { format } from 'date-fns';
import { formatCurrency } from '@/lib/formatters';
import type { CategorySlice } from '@/lib/analytics/analyticsData';

// ---------------------------------------------------------------------------
// Sistema visual (mm / pt)
// ---------------------------------------------------------------------------
export type RGB = [number, number, number];
export const INK: RGB = [18, 38, 58];        // #12263A texto (manual da marca)
export const MUTED: RGB = [74, 91, 105];     // #4A5B69 texto de apoio
export const HAIRLINE: RGB = [226, 232, 240];
export const SURFACE: RGB = [248, 250, 252];
export const BRAND: RGB = [15, 61, 102];     // #0F3D66 azul-noite
export const INCOME: RGB = [21, 128, 61];    // tons escuros: legíveis impressos
export const EXPENSE: RGB = [198, 40, 40];   // #C62828
export const WARNING: RGB = [138, 83, 0];    // #8A5300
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
export const MX = 16;                         // margem lateral
export const CONTENT_W = PAGE_W - 2 * MX;
export const RIGHT = PAGE_W - MX;
const BOTTOM = PAGE_H - 20;            // limite do conteúdo (rodapé abaixo)
export const ROW_H = 7;

/** Espaço comum depois do "R$": o jsPDF mede errado o espaço fixo e desalinha os textos à direita */
export const money = (reais: number): string => formatCurrency(Math.round(reais * 100)).replace(/\u00a0/g, ' ');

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
export function axisMoney(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e6) {return `R$ ${(v / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mi`;}
  if (a >= 1e3) {return `R$ ${(v / 1e3).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil`;}
  return `R$ ${Math.round(v)}`;
}

/** Escala "redonda" para o eixo: topo e passo */
export function niceScale(max: number, ticks = 4): { top: number; step: number } {
  if (max <= 0) {return { top: 1, step: 0.25 };}
  const raw = max / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  return { top: step * Math.ceil(max / step), step };
}

export interface ReportInfo {
  title: string;
  /** Linha abaixo do título, repetida no topo das páginas seguintes */
  periodLabel: string;
  /** Filtros ativos, ex.: "Conta: Itaú" */
  filters: string[];
  generatedAt: Date;
}

export interface ReportKpi { label: string; value: string; color: RGB }

/** Desenha a capa e devolve as ferramentas para as seções; `y` é a posição atual. */
export function startReport(pdf: jsPDF, m: ReportInfo) {
  const doc = { y: 0 };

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
    pdf.text(m.title, MX + 21, 12);
    right(m.periodLabel, RIGHT, 12);
    hline(MX, RIGHT, 15);
    doc.y = 24;
  };
  /** Abre uma página nova com o cabeçalho discreto */
  const newPage = () => { pdf.addPage(); runningHeader(); };
  /** Garante espaço; devolve true se abriu página nova */
  const ensure = (h: number): boolean => {
    if (doc.y + h <= BOTTOM) {return false;}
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
    pdf.rect(MX, doc.y - 3.6, 1, 4.6, 'F');
    font(12, 'bold');
    pdf.text(title, MX + 3.5, doc.y);
    if (subtitle) {
      font(8, 'normal', MUTED);
      right(subtitle, RIGHT, doc.y);
    }
    doc.y += 7;
  };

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
  pdf.text(m.title, MX, BAND_H + 14);
  font(12, 'normal', MUTED);
  pdf.text(m.periodLabel, MX, BAND_H + 21);
  doc.y = BAND_H + 27;
  if (m.filters.length > 0) {
    font(8, 'normal', MUTED);
    const lines: string[] = pdf.splitTextToSize(`Filtros aplicados: ${m.filters.join('  ·  ')}`, CONTENT_W);
    pdf.text(lines, MX, doc.y);
    doc.y += lines.length * 3.6;
  }
  hline(MX, RIGHT, doc.y, HAIRLINE, 0.3);
  doc.y += 9;

  /** Até quatro cartões de indicador lado a lado */
  const kpiTiles = (kpis: ReportKpi[]) => {
    const gap = 4;
    const tileW = (CONTENT_W - gap * 3) / 4;
    const tileH = 21;
    kpis.forEach((k, i) => {
      const x = MX + i * (tileW + gap);
      fill(SURFACE);
      pdf.roundedRect(x, doc.y, tileW, tileH, 1.5, 1.5, 'F');
      fill(k.color);
      pdf.rect(x, doc.y + 3, 0.9, tileH - 6, 'F');
      font(6.5, 'bold', MUTED);
      pdf.text(k.label, x + 4, doc.y + 7, { charSpace: 0.3 });
      // valor: reduz a fonte até caber no cartão
      let size = 14;
      font(size, 'bold', k.color);
      while (size > 9 && pdf.getTextWidth(k.value) > tileW - 7) { size -= 0.5; pdf.setFontSize(size); }
      pdf.text(k.value, x + 4, doc.y + 15.5);
    });
    doc.y += tileH + 12;
  };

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
        pdf.text(`${title} (continuação)`, MX, doc.y);
        doc.y += 6;
      }
      font(6.5, 'bold', MUTED);
      pdf.text('CATEGORIA', MX + 2, doc.y, { charSpace: 0.3 });
      right('VALOR', valueX, doc.y);
      right('%', pctX, doc.y);
      hline(MX, RIGHT, doc.y + 2);
      doc.y += 6.5;
    };
    ensure(ROW_H * 3);
    header(false);
    rows.forEach((r, i) => {
      if (ensure(ROW_H)) {header(true);}
      const c = r.muted ? HAIRLINE.map((v) => v - 40) as RGB : colorToRgb(r.fill || r.color, i);
      fill(c);
      pdf.circle(MX + 3, doc.y - 1.1, 1.2, 'F');
      font(8.5, 'normal', r.muted ? MUTED : INK);
      pdf.text(fit(r.category, nameW - 6), MX + 6, doc.y);
      fill(SURFACE);
      pdf.roundedRect(barX, doc.y - 2.6, barMaxW, 3, 0.8, 0.8, 'F');
      fill(c);
      const w = maxAmount > 0 ? Math.max((r.amount / maxAmount) * barMaxW, 0.8) : 0;
      if (w > 0) {pdf.roundedRect(barX, doc.y - 2.6, w, 3, 0.8, 0.8, 'F');}
      font(8.5, 'normal');
      right(money(r.amount), valueX, doc.y);
      font(8.5, 'normal', MUTED);
      right(`${(r.amount / total * 100).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`, pctX, doc.y);
      hline(MX, RIGHT, doc.y + 2.4);
      doc.y += ROW_H;
    });
    if (ensure(ROW_H)) {header(true);}
    font(8.5, 'bold');
    pdf.text('Total', MX + 6, doc.y);
    right(money(total), valueX, doc.y);
    font(8.5, 'bold', MUTED);
    right('100,0%', pctX, doc.y);
    doc.y += 12;
  };

  /** Observações em letra pequena no fim do relatório */
  const notesSection = (notes: string[]) => {
    font(7, 'normal', MUTED);
    const noteLines = notes.map((n) => pdf.splitTextToSize(`•  ${n}`, CONTENT_W - 2) as string[]);
    ensure(noteLines.reduce((h, l) => h + l.length * 3.3 + 0.8, 4));
    doc.y += 2;
    font(7, 'normal', MUTED);
    noteLines.forEach((l) => { pdf.text(l, MX, doc.y); doc.y += l.length * 3.3 + 0.8; });
  };

  /** Rodapé em todas as páginas: chamar por último */
  const finish = () => {
    const pages = pdf.getNumberOfPages();
    for (let p = 1; p <= pages; p++) {
      pdf.setPage(p);
      hline(MX, RIGHT, PAGE_H - 13);
      font(7, 'normal', MUTED);
      pdf.text(`Gerado pelo PlaniFlow em ${format(m.generatedAt, "dd/MM/yyyy 'às' HH:mm")}`, MX, PAGE_H - 8.5);
      right(`Página ${p} de ${pages}`, RIGHT, PAGE_H - 8.5);
    }
  };

  return Object.assign(doc, { font, fill, hline, fit, right, newPage, ensure, sectionTitle, kpiTiles, categorySection, notesSection, finish });
}
