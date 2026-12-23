/**
 * Limite das contas em REAIS (credit_limit). Antes: limit_amount em CENTAVOS,
 * misturado com saldo em reais.
 */
import { describe, it, expect } from 'vitest';
import { withCreditLimit } from '@/lib/offlineDatabase';
import { getAvailableBalance } from '@/lib/formatters';
import type { Account } from '@/types';

const acc = (o: Partial<Account> & Record<string, unknown>) =>
  ({ id: 'a', name: 'Conta', type: 'checking', balance: 0, color: '#000', ...o }) as Account;

describe('cache offline gravado antes da troca', () => {
  it('converte limit_amount (centavos) em credit_limit (reais) na leitura', () => {
    expect(withCreditLimit(acc({ limit_amount: 800000 })).credit_limit).toBe(8000);
    expect(withCreditLimit(acc({ limit_amount: 123456 })).credit_limit).toBe(1234.56);
  });

  it('não mexe em conta já no formato novo nem em conta sem limite', () => {
    expect(withCreditLimit(acc({ credit_limit: 500, limit_amount: 999 })).credit_limit).toBe(500);
    expect(withCreditLimit(acc({})).credit_limit).toBeUndefined();
  });
});

describe('getAvailableBalance (resultado em centavos)', () => {
  it('cartão: limite em reais menos a dívida', () => {
    expect(getAvailableBalance(acc({ type: 'credit', balance: -2340.75, credit_limit: 8000 }))).toBe(565925);
  });
  it('corrente com cheque especial: saldo + limite', () => {
    expect(getAvailableBalance(acc({ balance: -380.2, credit_limit: 1500 }))).toBe(111980);
  });
});
