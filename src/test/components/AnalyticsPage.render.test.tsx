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

  it('o evento do botão "Exportar PDF" chega à página', async () => {
    const spy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    render(<AnalyticsPage transactions={transactions} accounts={accounts} initialDateFilter="all" />);
    window.dispatchEvent(new Event(ANALYTICS_EXPORT_PDF_EVENT));
    // a exportação começa rolando a página para o topo antes de capturar
    await vi.waitFor(() => expect(spy).toHaveBeenCalledWith(0, 0));
    spy.mockRestore();
  });
});
