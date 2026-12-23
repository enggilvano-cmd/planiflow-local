/**
 * Logout seguro: o que ainda não foi enviado ao servidor e a sessão local.
 */
import { offlineQueue } from '@/lib/offlineQueue';
import { logger } from '@/lib/logger';

/**
 * Operações feitas offline ainda na fila (pendentes, em envio ou que falharam).
 * 'logout' é marcador de versões antigas, não é dado do usuário.
 */
export async function countUnsyncedOperations(): Promise<number> {
  try {
    const ops = await offlineQueue.getAll();
    return ops.filter((op) => op.type !== 'logout').length;
  } catch (error) {
    // Sem como ler a fila: não bloqueia a saída
    logger.warn('Não foi possível ler a fila offline:', error);
    return 0;
  }
}

/**
 * Remove a sessão salva pelo supabase-js (chave sb-<projeto>-auth-token).
 * Necessário offline: supabase.auth.signOut() chama o servidor e, sem rede,
 * devolve erro sem apagar a sessão local.
 */
export function clearLocalAuthSession(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && /^sb-.+-auth-token(-code-verifier)?$/.test(key)) {keys.push(key);}
    }
    keys.forEach((key) => localStorage.removeItem(key));
  } catch (error) {
    logger.warn('Não foi possível limpar a sessão local:', error);
  }
}
