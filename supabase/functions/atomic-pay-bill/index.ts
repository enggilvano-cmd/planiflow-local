import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { PayBillInputSchema, validateWithZod, validationErrorResponse } from '../_shared/validation.ts';
import { withRetry } from '../_shared/retry.ts';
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

    // Verificar se o período está fechado com retry
    const { data: isLocked } = await withRetry(
      async () => supabaseClient.rpc('is_period_locked', {
        p_user_id: user.id, 
        p_date: payment_date 
      })
    );

    if (isLocked) {
      logger.error('Period is locked:', payment_date);
      return new Response(
        JSON.stringify({ 
          error: 'Period is locked',
          message: 'Cannot create payments in a locked period. Please unlock the period first.' 
        }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Buscar contas com retry
    const { data: accounts, error: accError } = await withRetry(
      () => supabaseClient
        .from('accounts')
        .select('id, type, name')
        .in('id', [credit_account_id, debit_account_id])
        .eq('user_id', user.id)
    );

    if (accError || !accounts || accounts.length !== 2) {
      return new Response(JSON.stringify({ error: 'Invalid accounts' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    const creditAcc = accounts.find(a => a.id === credit_account_id)!;
    const debitAcc = accounts.find(a => a.id === debit_account_id)!;

    // Idempotência: com client_id os IDs das duas transações são fixos
    // (débito = client_id, crédito = derivado). Num reenvio, o que já foi
    // gravado é reaproveitado e só o que faltou é completado.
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
    const debitId = clientId ?? undefined;
    const creditId = clientId ? await deriveUuid(clientId, 'pay-bill-credit') : undefined;

    const fetchOwnTx = async (id: string | undefined) => {
      if (!id) {return null;}
      const { data, error } = await supabaseClient
        .from('transactions').select().eq('id', id).eq('user_id', user.id).maybeSingle();
      if (error) {throw error;}
      return data;
    };

    let debitTx = await fetchOwnTx(debitId);
    let creditTx = await fetchOwnTx(creditId);
    const replayed = !!(debitTx && creditTx);
    if (replayed) {
      logger.info('Replay de pagamento já gravado, client_id:', clientId);
    }

    // Inserir as duas transações vinculadas com retry
    // 1) Saída da conta bancária (expense, valor NEGATIVO para reduzir saldo)
    if (!debitTx) {
    const { data: insertedDebit, error: debitErr } = await withRetry(
      () => supabaseClient
        .from('transactions')
        .insert({
          ...(debitId ? { id: debitId } : {}),
          user_id: user.id,
          description: description || `Pagamento Fatura ${creditAcc.name}`,
          amount: -Math.abs(amount), // NEGATIVO para expense (sai dinheiro)
          date: payment_date,
          type: 'expense',
          category_id: null,
          account_id: debit_account_id,
          status: 'completed',
        })
        .select()
        .single()
    );

    if (debitErr) {
      console.error('[atomic-pay-bill] ERROR: debit insert failed:', debitErr);
      throw debitErr;
    }
    debitTx = insertedDebit;
    }

    // 2) Entrada no cartão (income, valor POSITIVO para reduzir dívida) com retry
    let creditInsertedNow = false;
    if (!creditTx) {
    const { data: insertedCredit, error: creditErr } = await withRetry(
      () => supabaseClient
        .from('transactions')
        .insert({
          ...(creditId ? { id: creditId } : {}),
          user_id: user.id,
          description: description || `Pagamento Recebido de ${debitAcc.name}`,
          amount: Math.abs(amount), // POSITIVO para income (reduz dívida)
          date: payment_date,
          type: 'income',
          category_id: null,
          account_id: credit_account_id,
          linked_transaction_id: debitTx.id,
          status: 'completed',
          // Se invoice_month foi fornecido, usar override manual
          invoice_month: invoice_month || null,
          invoice_month_overridden: invoice_month ? true : false,
        })
        .select()
        .single()
    );

    if (creditErr) {
      console.error('[atomic-pay-bill] ERROR: credit insert failed:', creditErr);
      await supabaseClient.from('transactions').delete().eq('id', debitTx.id);
      throw creditErr;
    }
    creditTx = insertedCredit;
    creditInsertedNow = true;
    }

    // Vincular a primeira (idempotente)
    const { error: linkErr } = await supabaseClient.from('transactions').update({ linked_transaction_id: creditTx.id }).eq('id', debitTx.id);
    if (linkErr) {
      console.error('[atomic-pay-bill] ERROR: link update failed:', linkErr);
      throw linkErr;
    }

    // Criar journal_entries (débito na liability, crédito no asset)
    const { data: coa } = await supabaseClient
      .from('chart_of_accounts')
      .select('id, code, category')
      .eq('user_id', user.id);

    // Lançamentos contábeis só quando o crédito foi gravado agora (evita duplicar em replay)
    if (creditInsertedNow && coa && coa.length > 0) {
      const liabilityCard = coa.find(a => a.code === '2.01.01')?.id; // Cartões de Crédito
      
      // Mapear conta bancária que está pagando
      let assetAccountId: string | undefined;
      if (debitAcc.type === 'checking') {
        assetAccountId = coa.find(a => a.code === '1.01.02')?.id;
      } else if (debitAcc.type === 'savings') {
        assetAccountId = coa.find(a => a.code === '1.01.03')?.id;
      } else if (debitAcc.type === 'investment') {
        assetAccountId = coa.find(a => a.code === '1.01.04')?.id;
      }

      // Fallback para primeira conta de ativo
      if (!assetAccountId) {
        assetAccountId = coa.find(a => a.code?.startsWith('1.01.'))?.id;
      }

      if (liabilityCard && assetAccountId) {
        await supabaseClient.from('journal_entries').insert([
          {
            user_id: user.id,
            transaction_id: creditTx.id,
            account_id: liabilityCard,
            entry_type: 'debit',
            amount: Math.abs(amount),
            description: creditTx.description,
            entry_date: payment_date,
          },
          {
            user_id: user.id,
            transaction_id: debitTx.id,
            account_id: assetAccountId,
            entry_type: 'credit',
            amount: Math.abs(amount),
            description: debitTx.description,
            entry_date: payment_date,
          }
        ]);
      }
    }

    // Recalcular saldos
    const { data: debitBal, error: debitBalErr } = await supabaseClient.rpc('recalculate_account_balance', { p_account_id: debit_account_id });
    if (debitBalErr) {
      console.error('[atomic-pay-bill] ERROR: debit balance recalc failed:', debitBalErr);
      throw debitBalErr;
    }

    const { data: creditBal, error: creditBalErr } = await supabaseClient.rpc('recalculate_account_balance', { p_account_id: credit_account_id });
    if (creditBalErr) {
      console.error('[atomic-pay-bill] ERROR: credit balance recalc failed:', creditBalErr);
      throw creditBalErr;
    }

    return new Response(JSON.stringify({
      debit_tx: debitTx,
      credit_tx: creditTx,
      debit_balance: debitBal?.[0],
      credit_balance: creditBal?.[0],
      success: true,
      replayed,
    }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

  } catch (error) {
    console.error('[atomic-pay-bill] ERROR:', error);
    return new Response(JSON.stringify({ error: (error as any).message }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
});
