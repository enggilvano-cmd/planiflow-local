-- =============================================================================
-- Auditoria 2 (23/12/2026), item 11: conta desativada / trial ou assinatura
-- vencidos eram bloqueados só na tela. Pela API (token válido) o usuário
-- continuava lendo e gravando. Agora o banco aplica a mesma regra do app
-- (useAuth.isSubscriptionActive):
--   perfil ativo E (admin | user | trial dentro do prazo | assinante no prazo)
--
-- 1. has_active_access(): a regra
-- 2. Política RESTRICTIVE nas tabelas de dados financeiros (soma-se às
--    existentes com AND). profiles, user_roles, user_settings e notificações
--    ficam de fora: a tela de "conta desativada"/perfil precisa delas.
-- 3. assert_user_access / validate_user_access (usados por todas as funções
--    atomic_* e afins) passam a exigir conta ativa
-- 4. Funções que conferem auth.uid() por conta própria: dashboard, totais e
--    restauração de backup recebem a mesma checagem
--
-- service_role, cron e gatilhos (sem auth.uid()) não são afetados.
-- Idempotente.
-- =============================================================================

BEGIN;

-- 1) Regra -------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.has_active_access(p_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_user_id IS NOT NULL
     -- consultar outra conta: só admin ou chamada interna (sem usuário)
     AND (auth.uid() IS NULL OR p_user_id = auth.uid() OR public.is_admin(auth.uid()))
     AND COALESCE((SELECT is_active FROM public.profiles WHERE user_id = p_user_id), false)
     AND public.is_subscription_active(p_user_id);
$$;

REVOKE ALL ON FUNCTION public.has_active_access(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_active_access(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.assert_active_access()
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  -- Sem usuário (service_role, cron, gatilhos internos): não se aplica
  IF auth.uid() IS NOT NULL AND NOT public.has_active_access(auth.uid()) THEN
    RAISE EXCEPTION 'Account inactive or subscription expired' USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_active_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assert_active_access() TO authenticated, service_role;

-- 2) Políticas restritivas -----------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['accounts','transactions','categories','chart_of_accounts','journal_entries',
                           'period_closures','account_locks','backup_schedules','backup_history'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "Conta ativa obrigatória" ON public.%I', t);
    EXECUTE format(
      'CREATE POLICY "Conta ativa obrigatória" ON public.%I AS RESTRICTIVE FOR ALL TO authenticated '
      'USING ((SELECT public.has_active_access())) WITH CHECK ((SELECT public.has_active_access()))', t);
  END LOOP;
END $$;

-- 3) Helpers de autorização das RPCs ----------------------------------------
CREATE OR REPLACE FUNCTION public.assert_user_access(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $function$
DECLARE
  v_uid  uuid := auth.uid();
  v_role text := coalesce(auth.role(), '');
BEGIN
  IF v_uid IS NULL THEN
    -- Requisição da API sem usuário logado (chave anon) -> bloquear.
    IF v_role IN ('anon', 'authenticated') THEN
      RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
    END IF;
    -- service_role, cron, gatilhos internos (sem JWT): permitido.
    RETURN;
  END IF;

  IF p_user_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'Unauthorized access: user_id does not match authenticated user'
      USING ERRCODE = '42501';
  END IF;

  PERFORM public.assert_active_access();
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_user_access(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
AS $function$
DECLARE
  v_auth_user_id uuid := auth.uid();
BEGIN
  IF v_auth_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required: user not authenticated' USING ERRCODE = '28000';
  END IF;
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User ID cannot be null' USING ERRCODE = '22004';
  END IF;
  IF p_user_id != v_auth_user_id THEN
    RAISE EXCEPTION 'Unauthorized access: user_id does not match authenticated user' USING ERRCODE = '42501';
  END IF;
  PERFORM public.assert_active_access();
  RETURN true;
END;
$function$;

-- 4) Funções com checagem própria: injeta a verificação no início do corpo ----
DO $$
DECLARE
  r record;
  v_def text;
  v_new text;
BEGIN
  FOR r IN
    SELECT p.oid, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('get_dashboard_metrics', 'get_transactions_totals', 'restore_user_backup')
  LOOP
    v_def := pg_get_functiondef(r.oid);
    CONTINUE WHEN v_def LIKE '%assert_active_access%';
    -- primeira linha "BEGIN" = início do corpo (DECLARE não contém BEGIN);
    -- alguns corpos foram gravados com CRLF
    v_new := regexp_replace(v_def, '\r?\nBEGIN[ \t]*\r?\n',
      E'\nBEGIN\n  PERFORM public.assert_active_access(); -- conta ativa (auditoria 2)\n');
    IF v_new = v_def THEN
      RAISE EXCEPTION 'Não achei o início do corpo de %', r.proname;
    END IF;
    EXECUTE v_new;
  END LOOP;
END $$;

COMMIT;
