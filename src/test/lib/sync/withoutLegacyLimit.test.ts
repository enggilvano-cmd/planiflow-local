import { describe, it, expect, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));

import { withoutLegacyLimit } from '@/lib/sync/handlers/entities';

describe('withoutLegacyLimit (fila offline de versões antigas)', () => {
  it('converte limit_amount (centavos) em credit_limit (reais) e remove a coluna antiga', () => {
    const out = withoutLegacyLimit({ name: 'Cartão', limit_amount: 800000 });
    expect(out).toEqual({ name: 'Cartão', credit_limit: 8000 });
  });

  it('limite antigo nulo vira credit_limit nulo', () => {
    expect(withoutLegacyLimit({ limit_amount: null })).toEqual({ credit_limit: null });
  });

  it('credit_limit presente tem prioridade', () => {
    expect(withoutLegacyLimit({ credit_limit: 1500, limit_amount: 999 })).toEqual({ credit_limit: 1500 });
  });

  it('payload novo passa sem mudança', () => {
    const p = { name: 'Conta', credit_limit: 10 };
    expect(withoutLegacyLimit(p)).toBe(p);
  });
});
