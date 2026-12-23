import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { PayBillInputSchema, validateWithZod, validationErrorResponse } from '../_shared/validation.ts';
import { rateLimiters } from '../_shared/rate-limiter.ts';
import { parseClientId, deriveUuid, InvalidClientIdError } from '../_shared/idempotency.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Logger estruturado
    const logger = {
      info: (msg: string, data?: unknown) => console.log(`[INFO] ${msg}`, data || ''),
      error: (msg: string, error?: unknown) => console.error(`[ERROR] ${msg}`, error || ''),
      warn: (msg: string, data?: unknown) => console.warn(`[WARN] ${msg}`, data || ''),
    };

    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: req.headers.get('Authorization')! } } }
    );

    const { data: { user }, error: userError } = await supabaseClient.auth.getUser();
    if (userError || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // Apply strict rate limiting for payment operations
    const rateLimitResponse = await rateLimiters.strict.middleware(req, user.id);
    if (rateLimitResponse) {
      logger.warn('Rate limit exceeded for user:', user.id);
      return rateLimitResponse;
    }

    const body = await req.json();

    logger.info('Processing bill payment for user:', user.id);

    // Validação Zod
    const validation = validateWithZod(PayBillInputSchema, body);
    if (!validation.success) {
      logger.error('Validation failed:', validation.errors);
      return validationErrorResponse(validation.errors, corsHeaders);
    }

    const { credit_account_id, debit_account_id, amount, payment_date, description, invoice_month } = validation.data;

    // Idempotência: com client_id os IDs das duas transações são fixos
    // (saída = client_id, entrada = derivado). Num reenvio o banco devolve o
    // que já foi gravado, sem duplicar.
    let clientId: string | null;
    try {
      clientId = parseClientId(body.client_id);
    } catch (e) {
      if (e instanceof InvalidClientIdError) {
        return new Response(JSON.stringify({ error: e.message, success: false }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
      throw e;
    }
    const debitId = clientId ?? null;
    const creditId = clientId ? await deriveUuid(clientId, 'pay-bill-credit') : null;

    // Tudo numa transação no banco (migração 20261223020000_atomic_pay_bill).
    // Antes eram 4 a 6 chamadas separadas: falha no meio deixava estado parcial.
    const { data, error } = await supabaseClient.rpc('atomic_pay_bill', {
      p_user_id: user.id,
      p_credit_account_id: credit_account_id,
      p_debit_account_id: debit_account_id,
      p_amount: amount,
      p_payment_date: payment_date,
      p_description: description ?? null,
      p_invoice_month: invoice_month ?? null,
      p_debit_id: debitId,
      p_credit_id: creditId,
    });

    if (error) {
      // Erros de regra voltam com a mensagem real (não um 500 genérico)
      const status = error.code === '42501' ? 403
        : error.code === '22023' || error.code === '22004' ? 400
        : error.code === '23505' ? 409
        : 500;
      console.error('[atomic-pay-bill] ERROR:', error.code, error.message);
      return new Response(JSON.stringify({ error: error.message, success: false }),
        { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    if (data?.replayed) {
      logger.info('Replay de pagamento já gravado, client_id:', clientId);
    }

    return new Response(JSON.stringify({
      debit_tx: data.debit_tx,
      credit_tx: data.credit_tx,
      debit_balance: data.debit_balance,
      credit_balance: data.credit_balance,
      success: true,
      replayed: !!data.replayed,
    }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

  } catch (error) {
    console.error('[atomic-pay-bill] ERROR:', error);
    return new Response(JSON.stringify({ error: (error as any).message }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
});
