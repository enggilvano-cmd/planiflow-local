-- =============================================================================
-- Criações idempotentes (auditoria 2026-12-21, item 2)
--
-- Problema: quando a resposta de uma criação se perde (timeout, queda de rede
-- depois do COMMIT), o app reenvia a operação e o lançamento entra duas vezes,
-- alterando o saldo duas vezes.
--
-- Solução: o cliente gera um UUID (client_id) por operação e o reutiliza em
-- todas as tentativas. As funções *_idem registram a chave e chamam a função
-- original NA MESMA TRANSAÇÃO:
--   - chave nova      -> executa; se deu certo grava o resultado, se falhou
--                        apaga a chave (permite nova tentativa).
--   - chave já usada  -> não executa nada; devolve o resultado gravado
--                        (replayed = true).
-- Duas chamadas simultâneas com a mesma chave se serializam no PRIMARY KEY.
--
-- As funções originais NÃO são alteradas (o corpo no servidor pode ter
-- ajustes feitos direto no banco). Clientes antigos continuam funcionando.
--
-- Idempotente: pode ser executada mais de uma vez.
-- =============================================================================

BEGIN;

-- Confere que as funções originais existem com a assinatura esperada
DO $$
BEGIN
  IF to_regprocedure('public.atomic_create_transaction(uuid,text,numeric,date,transaction_type,uuid,uuid,transaction_status,text,boolean)') IS NULL THEN
    RAISE EXCEPTION 'atomic_create_transaction com assinatura inesperada - migração abortada';
  END IF;
  IF to_regprocedure('public.atomic_create_transfer(uuid,uuid,uuid,numeric,date,text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'atomic_create_transfer com assinatura inesperada - migração abortada';
  END IF;
  IF to_regprocedure('public.atomic_create_fixed_transaction(uuid,text,numeric,date,transaction_type,uuid,uuid,transaction_status,boolean)') IS NULL THEN
    RAISE EXCEPTION 'atomic_create_fixed_transaction com assinatura inesperada - migração abortada';
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- Tabela de chaves (acesso só pelas funções SECURITY DEFINER)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.idempotency_keys (
  key        uuid PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  operation  text NOT NULL,
  result     jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_idempotency_keys_created_at ON public.idempotency_keys (created_at);

ALTER TABLE public.idempotency_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.idempotency_keys FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.idempotency_keys TO service_role;

-- -----------------------------------------------------------------------------
-- Helper: reserva a chave. Retorna NULL se é nova (prosseguir) ou o resultado
-- gravado se já foi usada. Chave de outro usuário = erro.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.idem_claim(p_key uuid, p_user_id uuid, p_operation text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_owner  uuid;
  v_op     text;
  v_result jsonb;
BEGIN
  IF p_key IS NULL THEN
    RAISE EXCEPTION 'client_id é obrigatório' USING ERRCODE = '22004';
  END IF;

  INSERT INTO public.idempotency_keys (key, user_id, operation)
  VALUES (p_key, p_user_id, p_operation)
  ON CONFLICT (key) DO NOTHING;

  IF FOUND THEN
    RETURN NULL; -- chave nova
  END IF;

  SELECT k.user_id, k.operation, k.result INTO v_owner, v_op, v_result
  FROM public.idempotency_keys k WHERE k.key = p_key;

  IF v_owner IS DISTINCT FROM p_user_id OR v_op IS DISTINCT FROM p_operation THEN
    RAISE EXCEPTION 'client_id já usado em outra operação' USING ERRCODE = '23505';
  END IF;

  RETURN coalesce(v_result, '{}'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.idem_claim(uuid, uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.idem_finish(p_key uuid, p_success boolean, p_result jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF p_success THEN
    UPDATE public.idempotency_keys SET result = p_result WHERE key = p_key;
  ELSE
    -- Falha lógica (a função original já desfez as escritas): libera a chave
    DELETE FROM public.idempotency_keys WHERE key = p_key;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.idem_finish(uuid, boolean, jsonb) FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- atomic_create_transaction_idem
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.atomic_create_transaction_idem(
  p_client_id uuid,
  p_user_id uuid,
  p_description text,
  p_amount numeric,
  p_date date,
  p_type public.transaction_type,
  p_category_id uuid,
  p_account_id uuid,
  p_status public.transaction_status,
  p_invoice_month text DEFAULT NULL,
  p_invoice_month_overridden boolean DEFAULT false
)
RETURNS TABLE(success boolean, transaction_id uuid, new_balance numeric, error_message text, replayed boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
#variable_conflict use_column
DECLARE
  v_prev jsonb;
  r      record;
BEGIN
  PERFORM public.assert_user_access(p_user_id);

  v_prev := public.idem_claim(p_client_id, p_user_id, 'create_transaction');
  IF v_prev IS NOT NULL THEN
    RETURN QUERY SELECT true, (v_prev->>'transaction_id')::uuid, (v_prev->>'new_balance')::numeric, NULL::text, true;
    RETURN;
  END IF;

  SELECT * INTO r FROM public.atomic_create_transaction(
    p_user_id => p_user_id, p_description => p_description, p_amount => p_amount,
    p_date => p_date, p_type => p_type, p_category_id => p_category_id,
    p_account_id => p_account_id, p_status => p_status,
    p_invoice_month => p_invoice_month, p_invoice_month_overridden => p_invoice_month_overridden
  );

  PERFORM public.idem_finish(p_client_id, coalesce(r.success, false),
    jsonb_build_object('transaction_id', r.transaction_id, 'new_balance', r.new_balance));

  RETURN QUERY SELECT r.success, r.transaction_id, r.new_balance, r.error_message, false;
END;
$$;

-- -----------------------------------------------------------------------------
-- atomic_create_transfer_idem
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.atomic_create_transfer_idem(
  p_client_id uuid,
  p_user_id uuid,
  p_from_account_id uuid,
  p_to_account_id uuid,
  p_amount numeric,
  p_date date,
  p_outgoing_description text DEFAULT NULL,
  p_incoming_description text DEFAULT NULL,
  p_status text DEFAULT 'completed'
)
RETURNS TABLE(success boolean, outgoing_transaction_id uuid, incoming_transaction_id uuid,
              from_balance numeric, to_balance numeric, error_message text, replayed boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
#variable_conflict use_column
DECLARE
  v_prev jsonb;
  r      record;
BEGIN
  PERFORM public.assert_user_access(p_user_id);

  v_prev := public.idem_claim(p_client_id, p_user_id, 'create_transfer');
  IF v_prev IS NOT NULL THEN
    RETURN QUERY SELECT true,
      (v_prev->>'outgoing_transaction_id')::uuid, (v_prev->>'incoming_transaction_id')::uuid,
      (v_prev->>'from_balance')::numeric, (v_prev->>'to_balance')::numeric, NULL::text, true;
    RETURN;
  END IF;

  SELECT * INTO r FROM public.atomic_create_transfer(
    p_user_id => p_user_id, p_from_account_id => p_from_account_id, p_to_account_id => p_to_account_id,
    p_amount => p_amount, p_date => p_date, p_outgoing_description => p_outgoing_description,
    p_incoming_description => p_incoming_description, p_status => p_status
  );

  PERFORM public.idem_finish(p_client_id, coalesce(r.success, false),
    jsonb_build_object('outgoing_transaction_id', r.outgoing_transaction_id,
                       'incoming_transaction_id', r.incoming_transaction_id,
                       'from_balance', r.from_balance, 'to_balance', r.to_balance));

  RETURN QUERY SELECT r.success, r.outgoing_transaction_id, r.incoming_transaction_id,
                      r.from_balance, r.to_balance, r.error_message, false;
END;
$$;

-- -----------------------------------------------------------------------------
-- atomic_create_fixed_transaction_idem
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.atomic_create_fixed_transaction_idem(
  p_client_id uuid,
  p_user_id uuid,
  p_description text,
  p_amount numeric,
  p_date date,
  p_type public.transaction_type,
  p_category_id uuid,
  p_account_id uuid,
  p_status public.transaction_status DEFAULT 'pending',
  p_is_provision boolean DEFAULT false
)
RETURNS TABLE(success boolean, parent_id uuid, created_count integer, error_message text, replayed boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
#variable_conflict use_column
DECLARE
  v_prev jsonb;
  r      record;
BEGIN
  PERFORM public.assert_user_access(p_user_id);

  v_prev := public.idem_claim(p_client_id, p_user_id, 'create_fixed');
  IF v_prev IS NOT NULL THEN
    RETURN QUERY SELECT true, (v_prev->>'parent_id')::uuid, (v_prev->>'created_count')::integer, NULL::text, true;
    RETURN;
  END IF;

  SELECT * INTO r FROM public.atomic_create_fixed_transaction(
    p_user_id => p_user_id, p_description => p_description, p_amount => p_amount,
    p_date => p_date, p_type => p_type, p_category_id => p_category_id,
    p_account_id => p_account_id, p_status => p_status, p_is_provision => p_is_provision
  );

  PERFORM public.idem_finish(p_client_id, coalesce(r.success, false),
    jsonb_build_object('parent_id', r.parent_id, 'created_count', r.created_count));

  RETURN QUERY SELECT r.success, r.parent_id, r.created_count, r.error_message, false;
END;
$$;

-- -----------------------------------------------------------------------------
-- Permissões: só usuários logados (e sistema)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.atomic_create_transaction_idem(uuid,uuid,text,numeric,date,transaction_type,uuid,uuid,transaction_status,text,boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.atomic_create_transfer_idem(uuid,uuid,uuid,uuid,numeric,date,text,text,text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.atomic_create_fixed_transaction_idem(uuid,uuid,text,numeric,date,transaction_type,uuid,uuid,transaction_status,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.atomic_create_transaction_idem(uuid,uuid,text,numeric,date,transaction_type,uuid,uuid,transaction_status,text,boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.atomic_create_transfer_idem(uuid,uuid,uuid,uuid,numeric,date,text,text,text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.atomic_create_fixed_transaction_idem(uuid,uuid,text,numeric,date,transaction_type,uuid,uuid,transaction_status,boolean) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Limpeza: chaves com mais de 180 dias (fila offline não guarda nada tão antigo)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'planiflow-cleanup-idempotency-keys';
    PERFORM cron.schedule(
      'planiflow-cleanup-idempotency-keys',
      '20 3 * * *',
      $cron$DELETE FROM public.idempotency_keys WHERE created_at < now() - interval '180 days'$cron$
    );
  ELSE
    RAISE NOTICE 'pg_cron ausente: limpeza de idempotency_keys não agendada';
  END IF;
END $$;

-- PostgREST: recarregar o cache de schema para expor as novas funções
NOTIFY pgrst, 'reload schema';

COMMIT;
