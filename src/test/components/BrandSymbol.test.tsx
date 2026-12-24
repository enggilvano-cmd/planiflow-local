import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { BrandSymbol, BrandLogo } from '@/components/brand/BrandSymbol';

describe('BrandSymbol (manual da marca)', () => {
  it('sobre fundo escuro: eixo e barras brancos, só a última barra dourada', () => {
    render(<BrandSymbol variant="onDark" />);
    const paths = screen.getByTestId('brand-symbol').querySelectorAll('path');
    expect(paths).toHaveLength(4);
    const classes = Array.from(paths).map((p) => p.getAttribute('class'));
    expect(classes.slice(0, 3).every((c) => c === 'stroke-white')).toBe(true);
    expect(classes[3]).toBe('stroke-forecast');
  });

  it('sobre fundo claro: azul-noite e azul Plani, dourado só no modo escuro', () => {
    render(<BrandSymbol variant="onLight" />);
    const paths = screen.getByTestId('brand-symbol').querySelectorAll('path');
    expect(paths[0].getAttribute('class')).toContain('stroke-brand-night');
    expect(paths[3].getAttribute('class')).toBe('stroke-primary dark:stroke-forecast');
  });

  it('é decorativo sem título e acessível com título', () => {
    const { rerender } = render(<BrandSymbol />);
    expect(screen.getByTestId('brand-symbol').getAttribute('aria-hidden')).toBe('true');
    rerender(<BrandSymbol title="PlaniFlow" />);
    expect(screen.getByRole('img', { name: 'PlaniFlow' })).toBeTruthy();
  });

  it('o nome é sempre escrito PlaniFlow', () => {
    render(<BrandLogo />);
    expect(screen.getByText('PlaniFlow')).toBeTruthy();
  });
});
