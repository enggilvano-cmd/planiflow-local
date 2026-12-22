/**
 * Regressão (item 13): ChartStyle chamava useEffect depois de `return null`.
 * Quando um gráfico passava de "com cores" para "sem cores", o efeito anterior
 * nunca era limpo e o CSS antigo ficava aplicado (violação das regras de hooks;
 * o React não lança erro quando o retorno acontece antes de qualquer hook).
 */
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { ChartContainer, type ChartConfig } from '@/components/ui/chart';

const Chart = ({ config }: { config: ChartConfig }) => (
  <ChartContainer id="evolucao" config={config}>
    <div />
  </ChartContainer>
);

describe('ChartStyle', () => {
  it('trocar para config sem cores remove o CSS antigo (antes ficava aplicado)', () => {
    const withColors: ChartConfig = { receita: { label: 'Receita', color: '#16a34a' } };
    const noColors: ChartConfig = { receita: { label: 'Receita' } };

    const { rerender } = render(<Chart config={withColors} />);
    expect(document.getElementById('chart-style-chart-evolucao')?.textContent).toContain('--color-receita: #16a34a');

    rerender(<Chart config={noColors} />);
    expect(document.getElementById('chart-style-chart-evolucao')).toBeNull();

    rerender(<Chart config={withColors} />);
    expect(document.getElementById('chart-style-chart-evolucao')?.textContent).toContain('--color-receita: #16a34a');
  });

  it('re-render com o mesmo conteúdo não recria o <style> (antes recriava em todo render)', () => {
    const { rerender } = render(<Chart config={{ a: { label: 'A', color: '#111111' } }} />);
    const first = document.getElementById('chart-style-chart-evolucao');
    rerender(<Chart config={{ a: { label: 'A', color: '#111111' } }} />); // objeto novo, mesmo conteúdo
    expect(document.getElementById('chart-style-chart-evolucao')).toBe(first);
  });
});
