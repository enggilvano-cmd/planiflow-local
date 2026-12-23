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

const initial: RecoveryLinkInfo = typeof window === 'undefined'
  ? { isRecovery: false, error: null }
  : parseRecoveryUrl(window.location.search, window.location.hash);

/** Como o app foi aberto (lido antes de o supabase-js limpar o endereço) */
export const initialRecoveryLink = (): RecoveryLinkInfo => initial;
