-- =============================================================================
-- Edição atômica de série de transações fixas (auditoria 2026-12-21, item 7)
--
-- Problema: editar uma transação fixa fazia N chamadas separadas (uma por mês
-- pendente). Uma falha no meio deixava metade da série com o valor novo e
-- metade com o antigo, sem desfazer.
--
-- A função existente atomic_update_transaction(..., 'all') não serve: aplicaria
-- a MESMA data a todos os meses e alteraria também os já concluídos.
--
-- atomic_edit_fixed_series faz, numa única transação, exatamente o que a tela
-- fazia em N chamadas:
--   - principal: editada só se estiver PENDENTE, com os campos como vieram
--   - filhas PENDENTES: mesmos campos; se a data mudou, troca só o DIA, mantendo
--     mês/ano de cada filha (dia 31 em fevereiro -> último dia do mês)
--   - concluídas: preservadas
--   - cada linha passa pela atomic_update_transaction(..., 'current') — mesmas
--     regras de sinal do valor, período fechado e lançamentos vinculados
--   - qualquer falha desfaz TUDO
--
-- Não altera nenhuma função existente. Idempotente (CREATE OR REPLACE).
-- =============================================================================

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.atomic_update_transaction(uuid,uuid,jsonb,text)') IS NULL THEN
    RAISE EXCEPTION 'atomic_update_transaction com assinatura inesperada - migração abortada';
  END IF;
  IF to_regprocedure('public.assert_user_access(uuid)') IS NULL THEN
    RAISE EXCEPTION 'assert_user_access ausente (aplique 20261221200000_security_hardening) - migração abortada';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.atomic_edit_fixed_series(
  p_user_id uuid,
  p_parent_id uuid,
  p_updates jsonb
)
RETURNS TABLE(success boolean, updated_count integer, error_message text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
#variable_conflict use_column
DECLARE
  v_updates     jsonb := coalesce(p_updates, '{}'::jsonb);
  v_parent      record;
  r             record;
  v_row_updates jsonb;
  v_res         record;
  v_new_day     integer;
  v_last_day    integer;
  v_target      date;
  v_count       integer := 0;
BEGIN
  PERFORM public.assert_user_access(p_user_id);

  -- Normalizações iguais às da Edge Function atomic-edit-transaction
  IF jsonb_typeof(v_updates->'invoice_month') = 'null' THEN
    v_updates := v_updates - 'invoice_month';
  END IF;
  IF v_updates ? 'amount' THEN
    v_updates := jsonb_set(v_updates, '{amount}', to_jsonb(abs((v_updates->>'amount')::numeric)));
  END IF;

  -- Só campos de edição da série. `status` fica de fora de propósito: marcar a
  -- série inteira como concluída não é uma edição de fixa.
  SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb) INTO v_updates
  FROM jsonb_each(v_updates)
  WHERE key IN ('description', 'amount', 'date', 'type', 'category_id', 'account_id',
                'invoice_month', 'invoice_month_overridden');

  IF v_updates = '{}'::jsonb THEN
    RETURN QUERY SELECT false, 0, 'Nenhum campo para atualizar'::text;
    RETURN;
  END IF;

  -- Trava a principal: duas edições simultâneas da mesma série se serializam
  SELECT t.id, t.user_id, t.is_fixed, t.parent_transaction_id
  INTO v_parent
  FROM transactions t
  WHERE t.id = p_parent_id
  FOR UPDATE;

  IF NOT FOUND OR v_parent.user_id IS DISTINCT FROM p_user_id THEN
    RETURN QUERY SELECT false, 0, 'Transação fixa não encontrada'::text;
    RETURN;
  END IF;
  IF v_parent.parent_transaction_id IS NOT NULL OR NOT coalesce(v_parent.is_fixed, false) THEN
    RETURN QUERY SELECT false, 0, 'Não é a transação principal de uma série fixa'::text;
    RETURN;
  END IF;

  IF v_updates ? 'date' THEN
    v_new_day := extract(day FROM (v_updates->>'date')::date)::int;
  END IF;

  FOR r IN
    SELECT t.id, t.date, (t.id = p_parent_id) AS is_parent
    FROM transactions t
    WHERE (t.id = p_parent_id OR t.parent_transaction_id = p_parent_id)
      AND t.user_id = p_user_id
      AND t.status = 'pending'
    ORDER BY t.date, t.id
    FOR UPDATE
  LOOP
    v_row_updates := v_updates;

    IF v_new_day IS NOT NULL AND NOT r.is_parent THEN
      v_last_day := extract(day FROM (date_trunc('month', r.date) + interval '1 month - 1 day'))::int;
      v_target := make_date(extract(year FROM r.date)::int, extract(month FROM r.date)::int,
                            least(v_new_day, v_last_day));
      v_row_updates := jsonb_set(v_row_updates, '{date}', to_jsonb(v_target::text));
    END IF;

    SELECT * INTO v_res
    FROM public.atomic_update_transaction(p_user_id, r.id, v_row_updates, 'current');

    IF NOT coalesce(v_res.success, false) THEN
      RAISE EXCEPTION 'Lançamento de % não pôde ser editado: %', r.date, coalesce(v_res.error_message, 'erro desconhecido');
    END IF;

    v_count := v_count + coalesce(v_res.updated_count, 0);
  END LOOP;

  RETURN QUERY SELECT true, v_count, NULL::text;

EXCEPTION WHEN OTHERS THEN
  -- O bloco inteiro é desfeito (nenhum mês fica com valor novo)
  RETURN QUERY SELECT false, 0, SQLERRM::text;
END;
$$;

REVOKE ALL ON FUNCTION public.atomic_edit_fixed_series(uuid, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.atomic_edit_fixed_series(uuid, uuid, jsonb) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
