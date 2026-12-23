/**
 * Mensagem real de um erro de Edge Function.
 *
 * Quando a função responde com status de erro, o supabase-js devolve um
 * FunctionsHttpError com a mensagem genérica "Edge Function returned a non-2xx
 * status code"; o motivo verdadeiro ("Period is locked", "Invalid accounts"...)
 * está no corpo da resposta, em `context`. Sem isto o usuário só via a genérica.
 */
const GENERIC = /non-2xx status code/i;

/** Tradução das mensagens de regra mais comuns devolvidas pelas funções. */
const KNOWN: Record<string, string> = {
  'Period is locked': 'Este período está fechado. Reabra o período para alterar lançamentos nele.',
  'Invalid accounts': 'Conta inválida ou que não pertence a você.',
  'Unauthorized': 'Sua sessão expirou. Entre novamente.',
  'Transaction not found': 'Lançamento não encontrado (talvez já tenha sido excluído).',
  'Account inactive or subscription expired':
    'Sua conta está inativa ou o período de acesso terminou. Fale com o administrador.',
};

export async function edgeFunctionErrorMessage(error: unknown, fallback = 'Erro desconhecido'): Promise<string> {
  const err = error as { message?: string; context?: { json?: () => Promise<unknown>; clone?: () => { json: () => Promise<unknown> } } } | null;
  let message = err?.message || fallback;
  try {
    const source = err?.context?.clone ? err.context.clone() : err?.context;
    const body = (await source?.json?.()) as { error?: string; message?: string } | undefined;
    const fromBody = body?.error || body?.message;
    if (fromBody) {message = fromBody;}
  } catch {
    // corpo não é JSON ou já foi lido: fica a mensagem que houver
  }
  if (GENERIC.test(message)) {message = fallback;}
  return KNOWN[message] ?? message;
}
