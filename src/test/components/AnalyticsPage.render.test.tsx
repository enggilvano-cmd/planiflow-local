/**
 * Renderização da tela de Relatórios depois da divisão (item 23): cada gráfico
 * de conta aparece só quando tem valor, com título e valores formatados em
 * reais (inclusive "crédito disponível", que antes era calculado em centavos).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';

vi.mock('@/hooks/useChartResponsive', () => ({
  useChartResponsive: () => ({
    chartConfig: { containerHeight: 'h-80', outerRadius: 100 },
    isMobile: false,
    isDesktop: true,
  }),
}));
vi.mock('@/hooks/useCategories', () => ({
  useCategories: () => ({
    categories: [
      { id: 'c-mer', name: 'Mercado', color: '#111', type: 'expense' },
      { id: 'c-sal', name: 'Salário', color: '#222', type: 'income' },
    ],
  }),
}));

// PDF: registra o que foi desenhado e o nome salvo, sem baixar nada
const pdfCalls = { texts: [] as string[], saved: [] as string[] };
vi.mock('@/lib/lazyImports', async () => {
  const { jsPDF } = await import('jspdf');
  class RecordingPDF extends jsPDF {
    constructor(...args: ConstructorParameters<typeof jsPDF>) {
      super(...args);
      const text = this.text.bind(this) as (...a: unknown[]) => unknown;
      this.text = ((t: string | string[], ...rest: unknown[]) => {
        pdfCalls.texts.push(...(Array.isArray(t) ? t : [t]));
        return text(t, ...rest);
      }) as unknown as typeof this.text;
      this.save = ((name: string) => { pdfCalls.saved.push(name); return this; }) as unknown as typeof this.save;
    }
  }
  return { loadJsPDF: async () => ({ jsPDF: RecordingPDF }) };
});

const { default: AnalyticsPage } = await import('@/components/analytics/AnalyticsPage');
const { ANALYTICS_EXPORT_PDF_EVENT } = await import('@/lib/analytics/exportEvent');

const accounts = [
  { id: 'cc', name: 'Inter - PJ', type: 'checking' as const, balance: -200, color: '#a00', limit_amount: 100000 },
  { id: 'po', name: 'Poupança', type: 'savings' as const, balance: 300, color: '#0a0' },
  { id: 'ca', name: 'Nubank', type: 'credit' as const, balance: -400, color: '#00a', limit_amount: 500000 },
];

const transactions = [
  { id: 't1', description: 'Feira', amount: -150, date: '2026-12-10', type: 'expense' as const, category: '', category_id: 'c-mer', account_id: 'cc', status: 'completed' as const },
  { id: 't2', description: 'Salário', amount: 5000, date: '2026-12-05', type: 'income' as const, category: '', category_id: 'c-sal', account_id: 'cc', status: 'completed' as const },
];

/** Cartão (financial-card) pelo título */
const card = (title: string): HTMLElement => {
  const heading = screen.getByText(title, { selector: 'h3, h3 *, div' });
  const el = heading.closest('.financial-card');
  if (!el) {throw new Error(`cartão não encontrado: ${title}`);}
  return el as HTMLElement;
};

describe('AnalyticsPage (renderização)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('mostra só os gráficos de conta com valor, com os valores em reais', () => {
    render(<AnalyticsPage transactions={transactions} accounts={accounts} initialDateFilter="all" />);

    // sem conta de investimento nem vale-refeição: esses cartões não aparecem
    expect(screen.queryByText('Saldo de Conta Investimento')).toBeNull();
    expect(screen.queryByText('Saldo de Vale Refeição/Alimentação')).toBeNull();

    // saldo da poupança
    expect(within(card('Saldo de Conta Poupança')).getAllByText(/R\$\s*300,00/).length).toBeGreaterThan(0);
    // cartão: limite 5.000 − usado 400 = 4.600 disponível; limite usado 400
    expect(within(card('Crédito Disponível - Cartões')).getAllByText(/R\$\s*4\.600,00/).length).toBeGreaterThan(0);
    expect(within(card('Limite Usado - Cartões')).getAllByText(/R\$\s*400,00/).length).toBeGreaterThan(0);
    // cheque especial: limite 1.000 − usado 200 = 800 disponível
    expect(within(card('Crédito Disponível - Cheque Especial')).getAllByText(/R\$\s*800,00/).length).toBeGreaterThan(0);
    expect(within(card('Limite Usado - Cheque Especial')).getAllByText(/R\$\s*200,00/).length).toBeGreaterThan(0);
  });

  it('tabelas por categoria com valores e percentuais', () => {
    render(<AnalyticsPage transactions={transactions} accounts={accounts} initialDateFilter="all" />);
    const despesas = card('Detalhes por Categoria - Despesas');
    expect(within(despesas).getByText('Mercado')).toBeTruthy();
    expect(within(despesas).getAllByText(/R\$\s*150,00/).length).toBeGreaterThan(0);
    expect(within(card('Detalhes por Categoria - Receitas')).getAllByText(/R\$\s*5\.000,00/).length).toBeGreaterThan(0);
  });

  it('o botão "Exportar PDF" gera o relatório com o período e os números da tela', async () => {
    render(<AnalyticsPage transactions={transactions} accounts={accounts} initialDateFilter="all" />);
    window.dispatchEvent(new Event(ANALYTICS_EXPORT_PDF_EVENT));
    await vi.waitFor(() => expect(pdfCalls.saved).toEqual(['Relatorio_Planiflow_completo.pdf']));
    const drawn = pdfCalls.texts;
    expect(drawn).toContain('Todo o período');
    expect(drawn.some((t) => /R\$\s*5\.000,00/.test(t))).toBe(true);
  });
});
