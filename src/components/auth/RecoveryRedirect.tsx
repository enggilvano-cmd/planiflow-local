import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { initialRecoveryLink } from '@/lib/auth/passwordRecovery';

const RESET_PATH = '/auth?mode=reset';

/**
 * Leva o link de "esqueci minha senha" para a tela "Definir nova senha" mesmo
 * quando ele abre fora de /auth: o servidor manda para a raiz quando não aceita
 * o endereço pedido, e um app já aberto pode receber o link em outra página.
 * Antes o app só aceitava a sessão de recuperação e entrava direto.
 */
export function RecoveryRedirect() {
  const navigate = useNavigate();
  const { pathname } = useLocation();

  useEffect(() => {
    if (pathname !== '/auth' && initialRecoveryLink().isRecovery) {
      void navigate(RESET_PATH, { replace: true });
    }
    // só na abertura do app
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY' && window.location.pathname !== '/auth') {
        void navigate(RESET_PATH, { replace: true });
      }
    });
    return () => data.subscription.unsubscribe();
  }, [navigate]);

  return null;
}
