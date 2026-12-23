import { useCallback, useEffect, useState } from 'react';
import { useAuth } from './useAuth';
import { useOnlineStatus } from './useOnlineStatus';
import { offlineDatabase } from '@/lib/offlineDatabase';
import { offlineSync } from '@/lib/offlineSync';
import { clearLocalAuthSession, countUnsyncedOperations } from '@/lib/auth/pendingChanges';
import { logger } from '@/lib/logger';
import { safeStorage } from '@/lib/safeStorage';
import type { User } from '@supabase/supabase-js';

const USER_CACHE_KEY = 'planiflow_offline_user';

export interface SignOutResult {
  error: unknown;
  /** true: há alterações não sincronizadas e o logout NÃO foi feito */
  blocked?: boolean;
  pendingCount?: number;
}

export function useOfflineAuth() {
  const isOnline = useOnlineStatus();
  const auth = useAuth();
  
  // Cache local para persistir o usuário mesmo se o Supabase falhar offline
  const [cachedUser, setCachedUser] = useState<User | null>(() => {
    return safeStorage.getJSON<User>(USER_CACHE_KEY);
  });

  // Mantém o cache atualizado sempre que o usuário online mudar
  useEffect(() => {
    if (auth.user) {
      setCachedUser(auth.user);
      if (!safeStorage.setJSON(USER_CACHE_KEY, auth.user)) {
        logger.error('Failed to cache user');
      }
    }
  }, [auth.user]);

  /**
   * Sair. Se houver alterações feitas offline ainda não enviadas, tenta
   * sincronizar; se sobrar algo, NÃO sai e devolve blocked + pendingCount para
   * a tela perguntar. Só com discardPending as alterações são descartadas.
   * (Antes o logout apagava a fila sem aviso: lançamentos offline sumiam.)
   */
  const signOut = useCallback(async (options?: { discardPending?: boolean }): Promise<SignOutResult> => {
    if (!options?.discardPending) {
      let pending = await countUnsyncedOperations();
      if (pending > 0 && isOnline) {
        try {
          await offlineSync.syncAll();
        } catch (e) {
          logger.warn('Sincronização antes do logout falhou:', e);
        }
        pending = await countUnsyncedOperations();
      }
      if (pending > 0) {
        return { error: null, blocked: true, pendingCount: pending };
      }
    }

    // 1. Limpeza imediata do cache local (crítico para segurança)
    safeStorage.removeItem(USER_CACHE_KEY);
    setCachedUser(null);

    // 2. Limpeza do banco de dados local
    try {
      await offlineDatabase.clearAll();
    } catch (e) {
      logger.error("Erro ao limpar banco local no logout", e);
    }

    // 3. Limpeza de caches do Service Worker (API e Storage)
    if ('caches' in window) {
      try {
        const keys = await caches.keys();
        await Promise.all(
          keys.map(key => {
            // Limpa caches específicos de dados do usuário
            if (key.includes('supabase-api-cache') || key.includes('supabase-storage-cache')) {
              return caches.delete(key);
            }
            return Promise.resolve();
          })
        );
        logger.info("Caches do Service Worker limpos com sucesso");
      } catch (e) {
        logger.error("Erro ao limpar caches do SW", e);
      }
    }

    if (isOnline) {
      const { error } = await auth.signOut();
      return { error };
    }

    // 4. Offline: o supabase.auth.signOut() precisa de rede e, sem ela, NÃO
    // remove a sessão salva — o app reabria logado. Antes ainda se enfileirava
    // um 'logout' que, na volta da rede, deslogava de novo e apagava a fila
    // (inclusive o que fosse feito depois). Agora a sessão local é removida aqui.
    clearLocalAuthSession();
    window.location.href = '/auth';
    return { error: null };
  }, [isOnline, auth]);

  // Se auth.user for nulo (ex: sem net), usa o cachedUser
  const effectiveUser = auth.user || cachedUser;
  
  // Se temos cache, a UI não precisa ficar em "loading" infinito
  const effectiveLoading = cachedUser ? false : auth.loading;

  return {
    ...auth,
    user: effectiveUser,
    loading: effectiveLoading,
    signOut,
    isOnline,
  };
}