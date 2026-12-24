import { describe, it, expect } from 'vitest';
import { pendingState, FORECAST_BADGE, ATTENTION_BADGE } from '@/lib/forecast';

describe('pendingState (dourado = previsto, atrasado = atenção)', () => {
  const today = '2026-12-23';

  it('pendente com data de hoje ou futura está previsto', () => {
    expect(pendingState('pending', '2026-12-23', today)).toBe('upcoming');
    expect(pendingState('pending', '2027-01-10', today)).toBe('upcoming');
  });

  it('pendente com data passada está atrasado', () => {
    expect(pendingState('pending', '2026-12-22', today)).toBe('overdue');
    expect(pendingState('pending', '2025-06-01T10:00:00', today)).toBe('overdue');
  });

  it('concluído ou sem data não tem estado de pendência', () => {
    expect(pendingState('completed', '2026-12-01', today)).toBeNull();
    expect(pendingState('pending', null, today)).toBeNull();
    expect(pendingState(undefined, '2026-12-01', today)).toBeNull();
  });

  it('aceita Date no horário local (sem virar o dia por fuso)', () => {
    expect(pendingState('pending', new Date(2026, 11, 23, 23, 30), today)).toBe('upcoming');
    expect(pendingState('pending', new Date(2026, 11, 22, 0, 5), today)).toBe('overdue');
  });

  it('selos: dourado com texto escuro; atenção com o par do tema', () => {
    expect(FORECAST_BADGE).toContain('bg-forecast');
    expect(FORECAST_BADGE).toContain('text-forecast-foreground');
    expect(FORECAST_BADGE).not.toMatch(/\btext-forecast\b(?!-)/);
    expect(ATTENTION_BADGE).toContain('bg-warning');
    expect(ATTENTION_BADGE).toContain('text-warning-foreground');
  });
});
