/**
 * Regressão (item 5a): unidades misturadas na validação de saldo/limite.
 * Banco: accounts.balance em REAIS; accounts.limit_amount em CENTAVOS.
 * Antes o saldo (reais) era somado ao limite (centavos): com cheque especial ou
 * cartão, o "disponível" saía ~100x maior e valores acima do limite passavam.
 */
import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { Account } from '@/types';

const pending: { amount: number }[] = [];
vi.mock('@/integrations/supabase/client', () => {
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'neq']) {q[m] = vi.fn(() => q);}
  q.then = (resolve: (v: unknown) => void) => resolve({ data: pending, error: null });
  return { supabase: { from: vi.fn(() => q) } };
});

const { useBalanceValidation, validateCreditLimitForAdd } = await import('@/hooks/useBalanceValidation');
const { getAvailableBalance } = await import('@/lib/formatters');

const acc = (over: Partial<Account>): Account => ({
  id: 'a', name: 'Conta', type: 'checking', balance: 0, color: '#000',
  user_id: 'u', created_at: '', updated_at: '', ...over,
} as Account);

// Intl usa espaço não separável entre "R$" e o número
const norm = (s?: string) => (s ?? '').replace(/\s/g, ' ');

const run = (account: Account, amountInCents: number) =>
  renderHook(() => useBalanceValidation({ account, amountInCents, transactionType: 'expense' })).result.current;

describe('useBalanceValidation — conta corrente com cheque especial', () => {
  // Saldo R$ 100,00 + limite R$ 500,00 = R$ 600,00 disponíveis
  const checking = acc({ balance: 100, limit_amount: 50000 });

  it('bloqueia valor acima do disponível (R$ 700 > R$ 600) — antes era aceito', () => {
    const r = run(checking, 70000);
    expect(r.isValid).toBe(false);
    expect(r.details.available).toBe(60000);
    expect(norm(r.errorMessage)).toContain('Disponível: R$ 600,00');
  });

  it('aceita valor dentro do disponível (R$ 550)', () => {
    expect(run(checking, 55000).isValid).toBe(true);
  });

  it('sem limite: R$ 150 numa conta com R$ 100 é bloqueado, mensagem em reais corretos', () => {
    const r = run(acc({ balance: 100 }), 15000);
    expect(r.isValid).toBe(false);
    expect(norm(r.errorMessage)).toContain('Saldo: R$ 100,00');
  });

  it('centavos do saldo são respeitados (R$ 100,50 cobre R$ 100,50, não R$ 100,51)', () => {
    const c = acc({ balance: 100.5 });
    expect(run(c, 10050).isValid).toBe(true);
    expect(run(c, 10051).isValid).toBe(false);
  });
});

describe('useBalanceValidation — cartão de crédito', () => {
  // Limite R$ 1.000, dívida R$ 900 => R$ 100 disponíveis (antes calculava R$ 991)
  const card = acc({ type: 'credit', balance: -900, limit_amount: 100000 });

  it('bloqueia R$ 200 com R$ 100 disponíveis', () => {
    const r = run(card, 20000);
    expect(r.isValid).toBe(false);
    expect(r.details.available).toBe(10000);
  });

  it('aceita R$ 50', () => {
    expect(run(card, 5000).isValid).toBe(true);
  });
});

describe('validateCreditLimitForAdd — considera pendentes (amount em REAIS no banco)', () => {
  it('limite R$ 1.000, dívida R$ 500, pendentes R$ 300 => R$ 200 disponíveis', async () => {
    pending.splice(0, pending.length, { amount: -300 });
    const card = acc({ type: 'credit', balance: -500, limit_amount: 100000 });
    const blocked = await validateCreditLimitForAdd(card, 25000, 'expense');
    expect(blocked.isValid).toBe(false);
    expect(blocked.details.available).toBe(20000);
    expect((await validateCreditLimitForAdd(card, 15000, 'expense')).isValid).toBe(true);
  });
});

describe('getAvailableBalance', () => {
  it('conta comum: saldo (reais) + limite (centavos) em CENTAVOS', () => {
    expect(getAvailableBalance(acc({ balance: 100, limit_amount: 50000 }))).toBe(60000);
  });
  it('cartão: limite - dívida em CENTAVOS', () => {
    expect(getAvailableBalance(acc({ type: 'credit', balance: -900, limit_amount: 100000 }))).toBe(10000);
  });
});
