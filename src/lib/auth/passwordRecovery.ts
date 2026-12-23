/**
 * Link de "esqueci minha senha".
 *
 * O e-mail leva a /auth?mode=reset#access_token=...&type=recovery. O supabase-js
 * abre a sessão e LIMPA o "#..." do endereço logo ao iniciar; por isso o link é
 * lido aqui, no carregamento do app (importado antes do cliente Supabase em
 * main.tsx). Sem isso a tela de login tratava a sessão de recuperação como
 * login comum e nunca oferecia a troca de senha.
 */
export interface RecoveryLinkInfo {
  /** O endereço é de um link de recuperação de senha */
  isRecovery: boolean;
  /** Erro devolvido pelo servidor (link vencido, já usado...) */
  error: string | null;
}

export function parseRecoveryUrl(search: string, hash: string): RecoveryLinkInfo {
  const query = new URLSearchParams(search);
  const fragment = new URLSearchParams(hash.replace(/^#/, ''));
  const isRecovery = query.get('mode') === 'reset' || fragment.get('type') === 'recovery';
  const errorCode = fragment.get('error_code') || query.get('error_code');
  const errorDescription = fragment.get('error_description') || query.get('error_description');
  const error = errorCode || errorDescription
    ? errorCode === 'otp_expired'
      ? 'Este link expirou ou já foi usado.'
      : (errorDescription?.replace(/\+/g, ' ') || 'Não foi possível validar o link.')
    : null;
  return { isRecovery: isRecovery || Boolean(error && query.get('mode') === 'reset'), error };
}

const NONE: RecoveryLinkInfo = { isRecovery: false, error: null };

let current: RecoveryLinkInfo = typeof window === 'undefined'
  ? NONE
  : parseRecoveryUrl(window.location.search, window.location.hash);

/** Como o app foi aberto (lido antes de o supabase-js limpar o endereço) */
export const initialRecoveryLink = (): RecoveryLinkInfo => current;

/**
 * O link já foi tratado (senha trocada ou usuário saiu da tela). Sem isso, um
 * logout depois reabria /auth na tela de "link inválido".
 */
export const clearRecoveryLink = (): void => { current = NONE; };

/**
 * Mensagem para falha ao pedir o e-mail de redefinição. O servidor aceita um
 * pedido por minuto por conta; antes o app só dizia "Erro ao enviar email".
 */
export function resetEmailErrorMessage(error: unknown): string {
  const e = (error ?? {}) as { status?: number; code?: string; message?: string };
  const message = e.message ?? '';
  const wait = /after (\d+) seconds?/i.exec(message);
  if (wait) {
    return `Um e-mail acabou de ser enviado. Aguarde ${wait[1]} segundos para pedir outro.`;
  }
  if (e.status === 429 || /rate limit/i.test(message) || e.code === 'over_email_send_rate_limit') {
    return 'Muitos e-mails enviados em pouco tempo. Tente novamente mais tarde.';
  }
  if (/failed to fetch|network/i.test(message)) {
    return 'Sem conexão com o servidor. Verifique a internet e tente de novo.';
  }
  return message ? `Não foi possível enviar o e-mail: ${message}` : 'Não foi possível enviar o e-mail de redefinição.';
}
