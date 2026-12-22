import { logger } from './logger';

/**
 * Último perfil carregado com sucesso, por usuário.
 *
 * Uso: abrir o app OFFLINE (PWA). Sem isso a busca do perfil falhava por rede e
 * a tela ficava em branco para sempre. Afeta só a interface deste aparelho: as
 * permissões continuam sendo aplicadas pelo servidor (RLS) a cada requisição.
 *
 * Apagado no logout. localStorage pode estar indisponível (janela anônima,
 * armazenamento bloqueado): toda leitura/escrita é tolerante a falhas.
 */
const PREFIX = 'planiflow:profile:';
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 dias

export function saveCachedProfile<T extends { user_id: string }>(profile: T): void {
  try {
    localStorage.setItem(PREFIX + profile.user_id, JSON.stringify({ savedAt: Date.now(), profile }));
  } catch (error) {
    logger.debug('profileCache: não foi possível gravar', error);
  }
}

export function loadCachedProfile<T>(userId: string): T | null {
  try {
    const raw = localStorage.getItem(PREFIX + userId);
    if (!raw) {return null;}
    const { savedAt, profile } = JSON.parse(raw) as { savedAt: number; profile: T & { user_id?: string } };
    if (!profile || profile.user_id !== userId || Date.now() - savedAt > MAX_AGE_MS) {return null;}
    return profile;
  } catch (error) {
    logger.debug('profileCache: não foi possível ler', error);
    return null;
  }
}

export function clearCachedProfiles(): void {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith(PREFIX)) {localStorage.removeItem(key);}
    }
  } catch (error) {
    logger.debug('profileCache: não foi possível limpar', error);
  }
}

// Mantido aqui por compatibilidade de import; a implementação fica em networkErrors.ts
export { isNetworkError } from './networkErrors';
