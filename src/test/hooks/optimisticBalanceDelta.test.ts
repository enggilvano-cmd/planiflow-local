import { describe, it, expect, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));

import { optimisticBalanceDelta } from '@/hooks/transactions/useTransactionMutations';

const base = { account_id: 'a', status: 'completed' as const };
const obj = (m: Map<string, number>) => Object.fromEntries(m);

describe('optimisticBalanceDelta (saldo na tela ao editar)', () => {
  it('despesa 100 -> 150 (valor gravado negativo): saldo cai 50', () => {
    expect(obj(optimisticBalanceDelta({ ...base, type: 'expense', amount: -100 }, { amount: -150 }))).toEqual({ a: -50 });
  });
  it('receita 100 -> 80: saldo cai 20', () => {
    expect(obj(optimisticBalanceDelta({ ...base, type: 'income', amount: 100 }, { amount: 80 }))).toEqual({ a: -20 });
  });
  it('troca de conta: devolve na antiga e tira na nova', () => {
    expect(obj(optimisticBalanceDelta({ ...base, type: 'expense', amount: -100 }, { account_id: 'b' }))).toEqual({ a: 100, b: -100 });
  });
  it('despesa vira receita: +200 no saldo', () => {
    expect(obj(optimisticBalanceDelta({ ...base, type: 'expense', amount: -100 }, { type: 'income', amount: 100 }))).toEqual({ a: 200 });
  });
  it('pendente não mexe no saldo; concluir passa a contar', () => {
    expect(obj(optimisticBalanceDelta({ ...base, status: 'pending', type: 'expense', amount: -100 }, { amount: -300 }))).toEqual({});
    expect(obj(optimisticBalanceDelta({ ...base, status: 'pending', type: 'expense', amount: -100 }, { status: 'completed' }))).toEqual({ a: -100 });
  });
});
