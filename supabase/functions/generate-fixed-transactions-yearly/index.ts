import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { corsHeaders } from '../_shared/cors.ts';
import { requireCronSecret } from '../_shared/cron-auth.ts';
import { renewFixedTransactionsForYear, nextYearInBrazil } from '../_shared/fixed-renewal.ts';

/**
 * Gera os lançamentos fixos do ano seguinte — rotina agendada (cron).
 * Exige X-Cron-Secret. Idempotente: pode rodar várias vezes sem duplicar.
 * Body opcional: { "year": 2027 } para gerar um ano específico.
 */
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const denied = requireCronSecret(req);
  if (denied) return denied;

  try {
    let year = nextYearInBrazil();
    try {
      const body = await req.json();
      const y = Number(body?.year);
      if (Number.isInteger(y) && y >= 2000 && y <= 2100) year = y;
    } catch { /* sem body */ }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { auth: { autoRefreshToken: false, persistSession: false } },
    );

    const result = await renewFixedTransactionsForYear(supabase, year);
    console.log('[generate-fixed-transactions-yearly] concluído', result);

    return new Response(JSON.stringify({ success: true, ...result }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('[generate-fixed-transactions-yearly] erro:', error);
    return new Response(
      JSON.stringify({ success: false, error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }
});
