import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { logger } from '@/lib/logger';

/** Nível da sessão gravado no token (aal1 = só senha; aal2 = senha + código). */
function tokenAal(accessToken: string | undefined): string | null {
  if (!accessToken) {return null;}
  try {
    const payload = accessToken.split('.')[1];
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    return (JSON.parse(json) as { aal?: string }).aal ?? null;
  } catch {
    return null;
  }
}

/**
 * A sessão precisa da segunda etapa? Sim quando o usuário tem fator verificado
 * e o token ainda não é aal2. Síncrono (lê a própria sessão): sem tela piscando
 * e vale também depois de recarregar a página, que antes pulava o código.
 */
export function mfaRequiredForSession(session: Session | null): boolean {
  const factors = (session?.user as { factors?: { status?: string }[] } | undefined)?.factors ?? [];
  if (!factors.some((f) => f.status === 'verified')) {return false;}
  return tokenAal(session?.access_token) !== 'aal2';
}

/**
 * Leitura da sessão + confirmação pelo Supabase (getAuthenticatorAssuranceLevel),
 * para o caso de a sessão não trazer a lista de fatores. O banco também exige
 * aal2 (migração 20261224110000_mfa_required): esta tela é o caminho para ele.
 */
export function useMfaRequired(session: Session | null): boolean {
  const fromSession = mfaRequiredForSession(session);
  const [fromServer, setFromServer] = useState(false);
  const token = session?.access_token;

  useEffect(() => {
    if (!token) {
      setFromServer(false);
      return;
    }
    let alive = true;
    supabase.auth.mfa
      .getAuthenticatorAssuranceLevel()
      .then(({ data, error }) => {
        if (error) {throw error;}
        if (alive) {setFromServer(data?.nextLevel === 'aal2' && data.currentLevel !== 'aal2');}
      })
      .catch((e: unknown) => logger.warn('Não foi possível conferir o nível da sessão:', e));
    return () => { alive = false; };
  }, [token]);

  return fromSession || fromServer;
}
