import { corsHeaders } from './cors.ts';

/**
 * Autenticação de rotinas agendadas (cron) — FALHA FECHADA.
 *
 * Exige o header `X-Cron-Secret` igual à variável de ambiente CRON_SECRET.
 * Se CRON_SECRET não estiver configurado, a função recusa todas as chamadas
 * (antes, sem a variável, as funções ficavam abertas).
 *
 * Retorna uma Response de erro para devolver imediatamente, ou null se autorizado.
 */
export function requireCronSecret(req: Request): Response | null {
  const expected = Deno.env.get('CRON_SECRET');
  const provided = req.headers.get('x-cron-secret');

  if (!expected) {
    console.error('[cron-auth] CRON_SECRET não configurado — chamada recusada');
    return json({ error: 'Server misconfigured' }, 503);
  }

  if (!provided || !timingSafeEqual(provided, expected)) {
    console.warn('[cron-auth] tentativa sem CRON_SECRET válido');
    return json({ error: 'Unauthorized' }, 401);
  }

  return null;
}

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  }
  return diff === 0;
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}
