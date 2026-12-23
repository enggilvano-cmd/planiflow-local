import { describe, it, expect } from 'vitest';
import { resetEmailErrorMessage } from '@/lib/auth/passwordRecovery';

describe('resetEmailErrorMessage', () => {
  it('limite de 1 pedido por minuto: diz quanto esperar', () => {
    const msg = resetEmailErrorMessage({ status: 429, code: 'over_email_send_rate_limit', message: 'For security purposes, you can only request this after 37 seconds.' });
    expect(msg).toBe('Um e-mail acabou de ser enviado. Aguarde 37 segundos para pedir outro.');
  });
  it('limite geral de e-mails', () => {
    expect(resetEmailErrorMessage({ status: 429, message: 'email rate limit exceeded' })).toMatch(/Muitos e-mails/);
  });
  it('sem conexão', () => {
    expect(resetEmailErrorMessage(new TypeError('Failed to fetch'))).toMatch(/Sem conexão/);
  });
  it('outros erros mostram o motivo', () => {
    expect(resetEmailErrorMessage({ message: 'Error sending recovery email' })).toBe('Não foi possível enviar o e-mail: Error sending recovery email');
    expect(resetEmailErrorMessage(undefined)).toBe('Não foi possível enviar o e-mail de redefinição.');
  });
});
