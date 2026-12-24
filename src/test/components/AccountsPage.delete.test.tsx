/**
 * Excluir conta: a confirmação mostra o que some junto (antes dizia só o nome
 * e mostrava "Conta Excluída" na hora, mesmo quando a exclusão falhava).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const account = { id: 'acc-a', name: 'Conta A', type: 'checking', balance: 750, color: '#176EB5', user_id: 'u', credit_limit: null };
const preview = vi.fn();
const toast = vi.fn();

vi.mock('@/hooks/queries/useAccounts', () => ({ useAccounts: () => ({ accounts: [account] }) }));
vi.mock('@/context/SettingsContext', () => ({ useSettings: () => ({ formatCurrency: (v: number) => `R$ ${v}`, settings: {} }) }));
vi.mock('@/hooks/useAccountHandlers', () => ({ useAccountHandlers: () => ({ handleEditAccount: vi.fn() }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/lib/accounts/deletionPreview', async (orig) => ({
  ...(await orig<typeof import('@/lib/accounts/deletionPreview')>()),
  fetchAccountDeletionPreview: (...a: unknown[]) => preview(...a),
}));

import { AccountsPage } from '@/components/accounts/AccountsPage';

async function abrirExclusao() {
  const user = userEvent.setup();
  const onDelete = vi.fn();
  render(<AccountsPage onAddAccount={vi.fn()} onEditAccount={vi.fn()} onDeleteAccount={onDelete} />);
  await user.click(screen.getByRole('button', { name: 'Ações da conta Conta A' }));
  await user.click(await screen.findByText('Excluir'));
  return { user, onDelete };
}

describe('AccountsPage: excluir conta', () => {
  beforeEach(() => { preview.mockReset(); toast.mockReset(); });

  it('mostra quantos lançamentos somem, os ligados em outras contas e pede confirmação explícita', async () => {
    preview.mockResolvedValue({ ownCount: 3, linkedCount: 2, linkedAccounts: ['Conta B'] });
    const { user, onDelete } = await abrirExclusao();
    expect(preview).toHaveBeenCalledWith('acc-a');
    const box = await screen.findByTestId('account-delete-preview');
    await waitFor(() => expect(box.textContent).toContain('3 lançamentos desta conta serão excluídos.'));
    expect(box.textContent).toContain('2 lançamentos ligados em Conta B');
    expect(box.textContent).toContain('Esta ação não pode ser desfeita.');
    await user.click(screen.getByRole('button', { name: 'Excluir conta e lançamentos' }));
    expect(onDelete).toHaveBeenCalledWith('acc-a');
    // o resultado é avisado por quem exclui, não antes
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: 'Conta Excluída' }));
  });

  it('sem prévia (offline): aviso genérico e botão liberado', async () => {
    preview.mockResolvedValue(null);
    await abrirExclusao();
    const box = await screen.findByTestId('account-delete-preview');
    await waitFor(() => expect(box.textContent).toContain('também serão excluídos'));
    expect(screen.getByRole('button', { name: 'Excluir conta' })).toBeEnabled();
  });
});
