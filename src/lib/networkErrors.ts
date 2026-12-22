/**
 * Erro de conectividade (sem rede / requisição não chegou ao servidor) x erro
 * devolvido pelo servidor. Decide entre "enfileirar offline / usar cache" e
 * "mostrar o erro ao usuário".
 */
export function isNetworkError(message: string | undefined): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {return true;}
  return /failed to fetch|networkerror|network request failed|load failed|fetch failed|timeout|timed out/i.test(message ?? '');
}
