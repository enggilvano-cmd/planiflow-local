/**
 * client_id = chave de idempotência gerada pelo app (UUID) e reutilizada em
 * todas as tentativas da mesma operação. Com ela as funções chamam as RPCs
 * *_idem (migração 20261222000000), que não duplicam lançamentos em reenvios.
 * Sem ela (versões antigas do app em cache), mantém o comportamento anterior.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class InvalidClientIdError extends Error {}

/**
 * UUID determinístico derivado de outro (SHA-256 de `base:label`), para
 * operações que gravam mais de uma linha com uma só chave do cliente.
 */
export async function deriveUuid(base: string, label: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${base}:${label}`))
  );
  const b = digest.slice(0, 16);
  b[6] = (b[6] & 0x0f) | 0x50; // versão 5 (baseado em nome)
  b[8] = (b[8] & 0x3f) | 0x80; // variante RFC 4122
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Primeiro valor definido entre as fontes; lança se não for UUID. */
export function parseClientId(...sources: unknown[]): string | null {
  const value = sources.find((s) => s !== undefined && s !== null && s !== '');
  if (value === undefined) {return null;}
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new InvalidClientIdError('client_id inválido: deve ser um UUID');
  }
  return value;
}
