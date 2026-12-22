import type { PostgrestError } from '@supabase/supabase-js';

/**
 * Chave de idempotência (client_id) de uma operação de criação.
 *
 * Gerada UMA vez por ação do usuário e reutilizada em todas as tentativas
 * (tentativa online, fallback para a fila offline, retries da sincronização).
 * O servidor (RPCs *_idem, migração 20261222000000) grava a chave junto com o
 * lançamento; um reenvio com a mesma chave devolve o resultado original em vez
 * de criar outro lançamento e alterar o saldo de novo.
 */
export function newClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback RFC 4122 v4 (contextos sem randomUUID, ex.: HTTP não seguro)
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * true quando a RPC *_idem ainda não existe no servidor (migração não
 * aplicada). PGRST202 = função não encontrada no cache de schema.
 */
export function isMissingRpc(error: Pick<PostgrestError, 'code'> | null | undefined): boolean {
  return error?.code === 'PGRST202';
}
