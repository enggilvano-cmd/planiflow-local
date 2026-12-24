import { describe, it, expect } from 'vitest';
import { creditUsage } from '@/lib/creditUsage';

describe('creditUsage (alerta do limite a partir de 80%)', () => {
  it('sem dívida: normal', () => {
    expect(creditUsage(0, 500000)).toEqual({ ratio: 0, level: 'ok' });
  });

  it('abaixo de 80%: normal', () => {
    expect(creditUsage(79_00, 21_00).level).toBe('ok');
  });

  it('de 80% a menos de 100%: perto do limite', () => {
    expect(creditUsage(80_00, 20_00).level).toBe('near');
    // caso real da tela do usuário: R$ 51.379,55 usados e R$ 5.285,45 disponíveis (~91%)
    const r = creditUsage(5_137_955, 528_545);
    expect(r.level).toBe('near');
    expect(r.ratio).toBeCloseTo(0.907, 3);
  });

  it('100% ou disponível negativo: acima do limite', () => {
    expect(creditUsage(100_00, 0).level).toBe('over');
    expect(creditUsage(120_00, -20_00).level).toBe('over');
    expect(creditUsage(50_00, -50_00).level).toBe('over'); // cartão sem limite cadastrado
  });
});
