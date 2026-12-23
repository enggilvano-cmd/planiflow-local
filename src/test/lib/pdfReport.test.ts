/**
 * Relatório PDF das Análises, desenhado a partir dos dados.
 * Antes era captura da tela: no celular os cartões invadiam o rodapé, no tema
 * escuro saía preto e o nome do arquivo de "todo o período" era "personalizado".
 */
import { describe, it, expect } from 'vitest';
import { jsPDF } from 'jspdf';
import { colorToRgb, renderAnalyticsReport, reportFileName, reportPeriod, type AnalyticsReportModel } from '@/lib/analytics/pdfReport';
import type { CategorySlice } from '@/lib/analytics/analyticsData';

const PAGE_H = 297;
const CONTENT_BOTTOM = PAGE_H - 20;

/** Desenha e registra cada texto com a página e a posição vertical */
function draw(model: AnalyticsReportModel) {
  const pdf = new jsPDF('p', 'mm', 'a4');
  const texts: { text: string; y: number; page: number }[] = [];
  const original = pdf.text.bind(pdf);
  pdf.text = ((t: string | string[], x: number, y: number, opts?: unknown) => {
    const lines = Array.isArray(t) ? t : [t];
    lines.forEach((l, i) => texts.push({ text: l, y: y + i * 3.3, page: pdf.getCurrentPageInfo().pageNumber }));
    return original(t, x, y, opts as never);
  }) as typeof pdf.text;
  renderAnalyticsReport(pdf, model);
  return { pdf, texts };
}

const slice = (category: string, amount: number): CategorySlice =>
  ({ category, amount, color: '#123456', fill: '#123456', percentage: 0 });

const base: AnalyticsReportModel = {
  periodLabel: 'Dezembro de 2026',
  filters: [],
  generatedAt: new Date(2026, 11, 23, 10, 30),
  totals: { income: 5000, expenses: 1500 },
  monthly: [],
  expenses: [slice('Mercado', 1000), slice('Aluguel', 500)],
  income: [slice('Salário', 5000)],
  accounts: [
    { id: 'a', name: 'Conta', type: 'checking', balance: 1000, color: '#0f0', limit_amount: 0 },
    { id: 'c', name: 'Cartão', type: 'credit', balance: -400, color: '#00f', limit_amount: 500000 },
  ],
};

describe('reportPeriod / reportFileName', () => {
  const now = new Date(2026, 11, 23);
  it('nomeia período e arquivo conforme o filtro', () => {
    expect(reportPeriod({ dateFilter: 'current_month', selectedMonth: now, now })).toEqual({ label: 'Dezembro de 2026', slug: '2026-12' });
    expect(reportPeriod({ dateFilter: 'month_picker', selectedMonth: new Date(2026, 2, 1), now }).label).toBe('Março de 2026');
    expect(reportPeriod({ dateFilter: 'all', selectedMonth: now, now })).toEqual({ label: 'Todo o período', slug: 'completo' });
    expect(reportPeriod({ dateFilter: 'custom', selectedMonth: now, customStartDate: new Date(2026, 0, 1), customEndDate: new Date(2026, 2, 31), now }))
      .toEqual({ label: '01/01/2026 a 31/03/2026', slug: '2026-01-01_a_2026-03-31' });
    expect(reportFileName('completo')).toBe('Relatorio_Planiflow_completo.pdf');
  });
});

describe('colorToRgb', () => {
  it('converte hex, rgb e hsl; variável CSS cai na paleta', () => {
    expect(colorToRgb('#ff0000', 0)).toEqual([255, 0, 0]);
    expect(colorToRgb('#0f0', 0)).toEqual([0, 255, 0]);
    expect(colorToRgb('rgb(1, 2, 3)', 0)).toEqual([1, 2, 3]);
    expect(colorToRgb('hsl(0 100% 50%)', 0)).toEqual([255, 0, 0]);
    expect(colorToRgb('hsl(var(--primary))', 0)).toHaveLength(3);
  });
});

describe('renderAnalyticsReport', () => {
  it('mostra período, indicadores e numera as páginas', () => {
    const { texts } = draw(base);
    const all = texts.map((t) => t.text);
    expect(all).toContain('Dezembro de 2026');
    expect(all.some((t) => /R\$\s*5\.000,00/.test(t))).toBe(true);
    expect(all).toContain('70%'); // taxa de poupança (5000-1500)/5000
    expect(all).toContain('Página 1 de 1');
  });

  it('lista longa quebra de página sem invadir o rodapé e repete o cabeçalho', () => {
    const many = Array.from({ length: 70 }, (_, i) => slice(`Categoria ${i + 1}`, 100 + i));
    const { pdf, texts } = draw({ ...base, expenses: many, totals: { income: 5000, expenses: many.reduce((s, r) => s + r.amount, 0) } });
    const pages = pdf.getNumberOfPages();
    expect(pages).toBeGreaterThan(1);
    for (let p = 1; p <= pages; p++) {
      expect(texts.some((t) => t.page === p && t.text === `Página ${p} de ${pages}`)).toBe(true);
    }
    const content = texts.filter((t) => !/^(Página|Gerado pelo)/.test(t.text));
    expect(Math.max(...content.map((t) => t.y))).toBeLessThanOrEqual(CONTENT_BOTTOM);
    expect(texts.filter((t) => t.text === 'Despesas por categoria (continuação)').length).toBeGreaterThan(0);
    expect(texts.some((t) => t.text === 'Categoria 70')).toBe(true);
  });

  it('tabela fecha com o indicador: diferença vira linha própria', () => {
    const { texts } = draw({ ...base, totals: { income: 5000, expenses: 1800 } });
    const all = texts.map((t) => t.text);
    expect(all).toContain('Sem categoria');
    expect(all.some((t) => /R\$\s*300,00/.test(t))).toBe(true);
    expect(all.some((t) => /R\$\s*1\.800,00/.test(t))).toBe(true);
  });

  it('cartões: limite, usado e disponível em reais', () => {
    const { texts } = draw(base);
    const all = texts.map((t) => t.text);
    expect(all.some((t) => /R\$\s*4\.600,00/.test(t))).toBe(true); // 5.000 − 400
    expect(all).toContain('8%');
  });

  it('cartões: linha de total soma limite, usado e disponível', () => {
    const { texts } = draw({
      ...base,
      accounts: [
        { id: 'c1', name: 'Cartão A', type: 'credit', balance: -400, color: '#00f', limit_amount: 500000 },
        { id: 'c2', name: 'Cartão B', type: 'credit', balance: -1600, color: '#f00', limit_amount: 1500000 },
      ],
    });
    const all = texts.map((t) => t.text);
    const i = all.lastIndexOf('Total');
    expect(all.slice(i, i + 5)).toEqual([
      'Total',
      expect.stringMatching(/R\$\s*20\.000,00/), // limite 5.000 + 15.000
      expect.stringMatching(/R\$\s*2\.000,00/),  // usado 400 + 1.600
      expect.stringMatching(/R\$\s*18\.000,00/), // disponível
      '10%',                                     // 2.000 / 20.000
    ]);
  });
});
