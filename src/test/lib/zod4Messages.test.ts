/**
 * Zod 4: required_error / invalid_type_error / errorMap viraram a opção `error`.
 * Garante que as mensagens em português continuam saindo.
 */
import { describe, it, expect } from 'vitest';
import { addAccountSchema, markAsPaidSchema, addTransactionSchema } from '@/lib/validationSchemas';

const firstMessage = (r: { success: boolean; error?: { issues: { message: string; path: PropertyKey[] }[] } }, field: string) =>
  r.error?.issues.find((i) => i.path[0] === field)?.message;

describe('mensagens de validação (zod 4)', () => {
  it('campo obrigatório ausente x tipo inválido', () => {
    expect(firstMessage(addAccountSchema.safeParse({ name: 'X', color: '#000000' }), 'type')).toBe('Selecione o tipo da conta');
    expect(firstMessage(addAccountSchema.safeParse({ name: 'X', type: 'poupanca', color: '#000000' }), 'type')).toBe('Tipo de conta inválido');
  });

  it('data obrigatória e número inválido', () => {
    expect(firstMessage(markAsPaidSchema.safeParse({ amount: 10 }), 'date')).toBe('Selecione uma data');
    expect(firstMessage(markAsPaidSchema.safeParse({ date: new Date(), amount: 'abc' }), 'amount')).toBe('O valor deve ser um número');
  });

  it('regras próprias continuam (categoria obrigatória em despesa)', () => {
    const r = addTransactionSchema.safeParse({
      description: 'Compra', amount: 1000, date: '2026-12-01', type: 'expense', category_id: '',
      account_id: '6f1d2b7e-3c4a-4d5e-8f9a-0b1c2d3e4f50', status: 'completed',
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues.some((i) => i.message === 'Selecione uma categoria')).toBe(true);
  });
});
