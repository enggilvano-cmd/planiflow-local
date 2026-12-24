import { describe, it, expect } from 'vitest';
import { describeAccountDeletion } from '@/lib/accounts/deletionPreview';

describe('describeAccountDeletion (aviso antes de excluir conta)', () => {
  it('conta sem lançamentos', () => {
    expect(describeAccountDeletion({ ownCount: 0, linkedCount: 0, linkedAccounts: [] })).toEqual(['Esta conta não tem lançamentos.']);
  });

  it('diz quantos lançamentos somem e o que não volta', () => {
    expect(describeAccountDeletion({ ownCount: 1, linkedCount: 0, linkedAccounts: [] }))
      .toEqual(['1 lançamento desta conta será excluído.', 'Esta ação não pode ser desfeita.']);
    expect(describeAccountDeletion({ ownCount: 1234, linkedCount: 0, linkedAccounts: [] })[0])
      .toBe('1.234 lançamentos desta conta serão excluídos.');
  });

  it('avisa sobre lançamentos ligados em outras contas e o recálculo do saldo', () => {
    const lines = describeAccountDeletion({ ownCount: 3, linkedCount: 2, linkedAccounts: ['Conta B', 'Nubank'] });
    expect(lines[1]).toBe('2 lançamentos ligados em Conta B, Nubank (transferências ou pagamentos de fatura) também serão excluídos, e o saldo dessas contas será recalculado.');
    expect(lines[2]).toBe('Esta ação não pode ser desfeita.');
  });

  it('sem prévia (offline ou erro): aviso genérico', () => {
    const lines = describeAccountDeletion(null);
    expect(lines[0]).toContain('também serão excluídos');
    expect(lines[1]).toBe('Esta ação não pode ser desfeita.');
  });
});
