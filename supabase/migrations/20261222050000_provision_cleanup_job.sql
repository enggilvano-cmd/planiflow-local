-- =============================================================================
-- Expiração de provisões: do carregamento do dashboard para um job no servidor
-- (auditoria, item 17)
--
-- Regra de negócio (mantida): provisão = valor reservado no orçamento do mês.
-- Ao virar o mês, a parte PENDENTE (não usada) do mês ANTERIOR expira e é
-- apagada. Provisões concluídas ficam.
--
-- Antes:
--   - o app chamava cleanup_expired_provisions(user, data_do_aparelho) a cada
--     abertura do dashboard (escrita disfarçada de leitura, relógio do aparelho);
--   - havia uma 2ª versão cleanup_expired_provisions(uuid), executável por
--     qualquer usuário logado, que apagava TODAS as provisões antigas, inclusive
--     as concluídas e as principais de séries fixas;
--   - nem a versão boa protegia a PRINCIPAL de uma série fixa criada no mês
--     anterior (a série ficaria órfã);
--   - a auditoria gravava em `audit_log` (tabela inexistente; erro ignorado).
--
-- Agora:
--   - expire_pending_provisions(): lógica única, interna (só sistema);
--     protege principais de séries fixas; registra as linhas apagadas em
--     audit_logs (old_values) — dá para restaurar;
--   - job diário pg_cron 06:15 UTC (03:15 em Brasília), todos os usuários,
--     data de referência no fuso America/Sao_Paulo; diário = idempotente e se
--     recupera sozinho se uma execução falhar;
--   - cleanup_expired_provisions(uuid, date) mantida só para versões antigas do
--     app em cache (mesma lógica protegida, só para o próprio usuário);
--   - cleanup_expired_provisions(uuid) removida.
--
-- Backup das versões anteriores: backups/cleanup-expired-provisions-antes-20261222.sql
-- Idempotente.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- Lógica única
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.expire_pending_provisions(
  p_user_id uuid DEFAULT NULL,                 -- NULL = todos os usuários (job)
  p_reference_date date DEFAULT NULL           -- NULL = hoje em Brasília
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_ref           date := coalesce(p_reference_date, (now() AT TIME ZONE 'America/Sao_Paulo')::date);
  v_month_start   date := date_trunc('month', v_ref)::date;
  v_prev_start    date := (date_trunc('month', v_ref) - interval '1 month')::date;
  v_total         integer := 0;
BEGIN
  WITH deleted AS (
    DELETE FROM public.transactions t
    WHERE t.is_provision = true
      AND t.status = 'pending'                       -- só o que não foi usado
      AND t.date >= v_prev_start                     -- só o mês ANTERIOR
      AND t.date <  v_month_start
      AND NOT (coalesce(t.is_fixed, false) AND t.parent_transaction_id IS NULL)  -- nunca a principal de série fixa
      AND (p_user_id IS NULL OR t.user_id = p_user_id)
    RETURNING t.id, t.user_id, t.date, t.amount, t.description, t.type, t.category_id,
              t.account_id, t.parent_transaction_id, t.is_fixed, t.created_at
  ),
  per_user AS (
    SELECT user_id, count(*) AS n,
           jsonb_agg(to_jsonb(d) - 'user_id' ORDER BY d.date, d.id) AS rows
    FROM deleted d
    GROUP BY user_id
  ),
  audit AS (
    INSERT INTO public.audit_logs (user_id, action, resource_type, resource_id, old_values, new_values)
    SELECT user_id, 'expire_pending_provisions', 'transactions', NULL, rows,
           jsonb_build_object('deleted_count', n, 'month', to_char(v_prev_start, 'YYYY-MM'),
                              'reference_date', v_ref, 'source', CASE WHEN p_user_id IS NULL THEN 'cron' ELSE 'app' END)
    FROM per_user
    RETURNING 1
  )
  SELECT coalesce(sum(n), 0)::int INTO v_total FROM per_user;

  RETURN v_total;
END;
$$;

REVOKE ALL ON FUNCTION public.expire_pending_provisions(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_pending_provisions(uuid, date) TO service_role;

-- -----------------------------------------------------------------------------
-- Compatibilidade com versões antigas do app (PWA em cache): mesma lógica
-- protegida, apenas para o próprio usuário. A data do aparelho é ignorada
-- (referência = hoje em Brasília), para não depender do relógio do cliente.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cleanup_expired_provisions(p_user_id uuid, p_client_date date DEFAULT CURRENT_DATE)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  PERFORM public.assert_user_access(p_user_id);
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User ID cannot be null';
  END IF;
  RETURN public.expire_pending_provisions(p_user_id, NULL);
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_expired_provisions(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_provisions(uuid, date) TO authenticated, service_role;

-- Versão perigosa (apagava concluídas e principais de séries fixas)
DROP FUNCTION IF EXISTS public.cleanup_expired_provisions(uuid);

-- -----------------------------------------------------------------------------
-- Job diário: 06:15 UTC = 03:15 em Brasília
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'planiflow-expire-provisions';
    PERFORM cron.schedule(
      'planiflow-expire-provisions',
      '15 6 * * *',
      $cron$SELECT public.expire_pending_provisions()$cron$
    );
  ELSE
    RAISE NOTICE 'pg_cron ausente: job planiflow-expire-provisions não agendado';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
