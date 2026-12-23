/**
 * Link de "esqueci minha senha": a tela de autenticação tratava a sessão de
 * recuperação como login comum e não havia onde definir a nova senha.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { parseRecoveryUrl } from '@/lib/auth/passwordRecovery';

const updateUser = vi.fn(async (_: { password: string }) => ({ error: null as null | { message: string } }));
const aal = { currentLevel: 'aal1', nextLevel: 'aal1' };
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: {
    updateUser: (a: { password: string }) => updateUser(a),
    mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { ...aal }, error: null }) },
  } },
}));
// Etapa do código do autenticador (o componente real fala com o servidor)
vi.mock('@/components/TwoFactorVerify', () => ({
  TwoFactorVerify: ({ onVerified }: { onVerified: () => void }) => (
    <button onClick={() => { aal.currentLevel = 'aal2'; onVerified(); }}>Verificar código</button>
  ),
}));

const { ResetPasswordCard } = await import('@/components/auth/ResetPasswordCard');

describe('parseRecoveryUrl', () => {
  it('reconhece o link do app e o do servidor', () => {
    expect(parseRecoveryUrl('?mode=reset', '')).toEqual({ isRecovery: true, error: null });
    expect(parseRecoveryUrl('', '#access_token=x&type=recovery')).toEqual({ isRecovery: true, error: null });
    expect(parseRecoveryUrl('', '#access_token=x&type=signup').isRecovery).toBe(false);
    expect(parseRecoveryUrl('', '').isRecovery).toBe(false);
  });

  it('link vencido ou já usado vira mensagem clara', () => {
    expect(parseRecoveryUrl('?mode=reset', '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid'))
      .toEqual({ isRecovery: true, error: 'Este link expirou ou já foi usado.' });
  });
});

describe('ResetPasswordCard', () => {
  beforeEach(() => { updateUser.mockClear(); aal.currentLevel = 'aal1'; aal.nextLevel = 'aal1'; });

  const fill = (pwd: string, confirm: string) => {
    fireEvent.change(screen.getByLabelText('Nova senha'), { target: { value: pwd } });
    fireEvent.change(screen.getByLabelText('Confirmar nova senha'), { target: { value: confirm } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar nova senha' }));
  };

  it('valida tamanho e confirmação antes de enviar', () => {
    render(<ResetPasswordCard hasSession linkError={null} onDone={vi.fn()} onBackToLogin={vi.fn()} />);
    fill('123', '123');
    expect(screen.getByText(/pelo menos 6 caracteres/)).toBeTruthy();
    fill('segura123', 'outra123');
    expect(screen.getByText('As senhas não coincidem.')).toBeTruthy();
    expect(updateUser).not.toHaveBeenCalled();
  });

  it('salva a nova senha e entra no app', async () => {
    const onDone = vi.fn();
    render(<ResetPasswordCard hasSession linkError={null} onDone={onDone} onBackToLogin={vi.fn()} />);
    fill('segura123', 'segura123');
    await waitFor(() => expect(updateUser).toHaveBeenCalledWith({ password: 'segura123' }));
    expect(await screen.findByText(/Senha alterada/)).toBeTruthy();
    await waitFor(() => expect(onDone).toHaveBeenCalled(), { timeout: 3000 });
  });

  it('conta com 2FA: pede o código antes e depois salva a senha', async () => {
    aal.nextLevel = 'aal2';
    const onDone = vi.fn();
    render(<ResetPasswordCard hasSession linkError={null} onDone={onDone} onBackToLogin={vi.fn()} />);
    fill('segura123', 'segura123');
    fireEvent.click(await screen.findByRole('button', { name: 'Verificar código' }));
    await waitFor(() => expect(updateUser).toHaveBeenCalledWith({ password: 'segura123' }));
    expect(await screen.findByText(/Senha alterada/)).toBeTruthy();
  });

  it('servidor exige 2FA (erro AAL2): mostra o código em vez do erro', async () => {
    updateUser.mockResolvedValueOnce({ error: { message: 'AAL2 session is required to update email or password when MFA is enabled.' } });
    render(<ResetPasswordCard hasSession linkError={null} onDone={vi.fn()} onBackToLogin={vi.fn()} />);
    fill('segura123', 'segura123');
    expect(await screen.findByRole('button', { name: 'Verificar código' })).toBeTruthy();
    expect(screen.queryByText(/AAL2/)).toBeNull();
  });

  it('sem sessão (link inválido): explica e oferece novo link', () => {
    const back = vi.fn();
    render(<ResetPasswordCard hasSession={false} linkError="Este link expirou ou já foi usado." onDone={vi.fn()} onBackToLogin={back} />);
    expect(screen.getByText('Link inválido ou expirado')).toBeTruthy();
    expect(screen.getByText(/Este link expirou/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Pedir novo link' }));
    expect(back).toHaveBeenCalled();
  });
});
