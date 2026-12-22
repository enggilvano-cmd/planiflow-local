-- =============================================================================
-- Security hardening (auditoria 2026-12-21)
--
-- 1. assert_user_access(): checagem de dono que NÃO quebra chamadas de sistema
--    (service_role, cron, gatilhos do GoTrue no cadastro).
-- 2. Injeta a checagem no início de toda função SECURITY DEFINER (plpgsql) do
--    schema public que recebe p_user_id e ainda não valida o chamador.
--    Trabalha sobre a definição ATUAL de cada função (pg_get_functiondef),
--    para não reverter alterações feitas direto no banco.
-- 3. recalculate_account_balance: exige que a conta seja do chamador.
-- 4. validate_user_access: corrige ERRCODEs inválidos (PGRST4xx não é SQLSTATE).
-- 5. Remove EXECUTE de anon/PUBLIC nas funções que recebem p_user_id/p_account_id.
-- 6. debug_logs: ativa RLS e remove acesso de anon/authenticated.
-- 7. backup_history: remove política de INSERT aberta a todos.
--
-- Idempotente: pode ser executada mais de uma vez.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Helper
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assert_user_access(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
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
END;
$$;

REVOKE ALL ON FUNCTION public.assert_user_access(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assert_user_access(uuid) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Injetar checagem nas funções SECURITY DEFINER com p_user_id
-- -----------------------------------------------------------------------------
DO $do$
DECLARE
  r       record;
  v_def   text;
  v_new   text;
  v_check text := E'\n  -- [security_hardening 2026-12-21]\n  PERFORM public.assert_user_access(p_user_id);\n';
BEGIN
  FOR r IN
    SELECT p.oid, p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_language l  ON l.oid = p.prolang
    WHERE n.nspname = 'public'
      AND p.prosecdef
      AND l.lanname = 'plpgsql'
      AND p.prokind = 'f'
      AND 'p_user_id' = ANY (p.proargnames)
      AND p.proname NOT IN ('assert_user_access', 'validate_user_access')
  LOOP
    v_def := pg_get_functiondef(r.oid);

    IF v_def ~* '(assert_user_access|validate_user_access|auth\.uid\(\))' THEN
      RAISE NOTICE 'já valida o chamador, mantida: %', r.sig;
      CONTINUE;
    END IF;

    -- Insere logo após o primeiro BEGIN do corpo ($function$ ... BEGIN)
    v_new := regexp_replace(v_def, '(\$function\$.*?\mBEGIN\M)', '\1' || v_check, 'i');

    IF v_new = v_def THEN
      RAISE WARNING 'NÃO foi possível corrigir (corpo inesperado): %', r.sig;
      CONTINUE;
    END IF;

    EXECUTE v_new;
    RAISE NOTICE 'checagem adicionada: %', r.sig;
  END LOOP;
END;
$do$;

-- -----------------------------------------------------------------------------
-- 3. recalculate_account_balance: conta deve ser do chamador
-- -----------------------------------------------------------------------------
DO $do$
DECLARE
  r       record;
  v_def   text;
  v_new   text;
  v_check text := E'\n  -- [security_hardening 2026-12-21]\n  IF auth.uid() IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = p_account_id AND a.user_id = auth.uid()) THEN\n    RAISE EXCEPTION ''Unauthorized access to account'' USING ERRCODE = ''42501'';\n  END IF;\n  IF auth.uid() IS NULL AND coalesce(auth.role(), '''') IN (''anon'', ''authenticated'') THEN\n    RAISE EXCEPTION ''Authentication required'' USING ERRCODE = ''28000'';\n  END IF;\n';
BEGIN
  FOR r IN
    SELECT p.oid, p.oid::regprocedure AS sig
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'recalculate_account_balance'
  LOOP
    v_def := pg_get_functiondef(r.oid);
    IF v_def LIKE '%security_hardening 2026-12-21%' THEN
      CONTINUE;
    END IF;
    v_new := regexp_replace(v_def, '(\$function\$.*?\mBEGIN\M)', '\1' || v_check, 'i');
    IF v_new <> v_def THEN
      EXECUTE v_new;
      RAISE NOTICE 'checagem adicionada: %', r.sig;
    END IF;
  END LOOP;
END;
$do$;

-- -----------------------------------------------------------------------------
-- 4. validate_user_access com SQLSTATEs válidos
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.validate_user_access(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
AS $$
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
  RETURN true;
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. Sem EXECUTE para anon/PUBLIC em funções que recebem p_user_id/p_account_id
-- -----------------------------------------------------------------------------
DO $do$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind = 'f'
      AND (p.proargnames && ARRAY['p_user_id', 'p_account_id']::text[])
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', r.sig);
  END LOOP;
END;
$do$;

-- -----------------------------------------------------------------------------
-- 6. debug_logs: fechada (só service_role, que ignora RLS)
-- -----------------------------------------------------------------------------
ALTER TABLE IF EXISTS public.debug_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.debug_logs FROM anon, authenticated;

-- -----------------------------------------------------------------------------
-- 7. backup_history: só o service_role (que ignora RLS) insere
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Service role can insert backup history" ON public.backup_history;

COMMIT;
