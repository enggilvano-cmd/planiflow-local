-- =============================================================================
-- Rotinas automáticas no banco (auditoria 2026-12-21)
--
-- 1. deactivate_expired_trials: só desativa quem é APENAS 'trial' (nunca admin,
--    user ou subscriber). Antes desativava qualquer perfil com teste vencido —
--    inclusive os administradores.
-- 2. deactivate_expired_subscriptions: usava profiles.role (coluna inexistente,
--    falhava sempre). Agora usa user_roles e nunca atinge admin.
-- 3. Ambas registram na auditoria só quem foi desativado NAQUELA execução
--    (antes registravam todos os já desativados, todo dia).
-- 4. Só cron/service_role executam as desativações.
-- 5. Remove cleanup_duplicate_initial_balance (sem uso; apagava lançamentos
--    identificando-os por texto).
-- 6. Agenda no pg_cron (horários em UTC; Brasília = UTC-3):
--      planiflow-deactivate-trials         00h05 BRT diário
--      planiflow-deactivate-subscriptions  00h10 BRT diário
--      planiflow-cleanup-orphan-journal    domingo 05h BRT
-- Idempotente.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.deactivate_expired_trials()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  WITH deactivated AS (
    UPDATE public.profiles p
    SET is_active = false
    WHERE p.trial_expires_at < now()
      AND p.is_active = true
      AND EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = p.user_id AND r.role = 'trial')
      AND NOT EXISTS (
        SELECT 1 FROM public.user_roles r
        WHERE r.user_id = p.user_id AND r.role IN ('admin', 'user', 'subscriber')
      )
    RETURNING p.user_id
  )
  INSERT INTO public.audit_logs (user_id, action, resource_type, resource_id)
  SELECT user_id, 'trial_expired', 'profile', user_id::text FROM deactivated;
END;
$$;

CREATE OR REPLACE FUNCTION public.deactivate_expired_subscriptions()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  WITH deactivated AS (
    UPDATE public.profiles p
    SET is_active = false
    WHERE p.subscription_expires_at < now()
      AND p.is_active = true
      AND EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = p.user_id AND r.role = 'subscriber')
      AND NOT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = p.user_id AND r.role = 'admin')
    RETURNING p.user_id
  )
  INSERT INTO public.audit_logs (user_id, action, resource_type, resource_id)
  SELECT user_id, 'subscription_expired', 'profile', user_id::text FROM deactivated;
END;
$$;

REVOKE ALL ON FUNCTION public.deactivate_expired_trials() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.deactivate_expired_subscriptions() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cleanup_orphan_journal_entries() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deactivate_expired_trials() TO service_role;
GRANT EXECUTE ON FUNCTION public.deactivate_expired_subscriptions() TO service_role;
GRANT EXECUTE ON FUNCTION public.cleanup_orphan_journal_entries() TO service_role;

DROP FUNCTION IF EXISTS public.cleanup_duplicate_initial_balance();

-- Agendamentos (cron.schedule com nome atualiza o job se já existir)
SELECT cron.schedule('planiflow-deactivate-trials',        '5 3 * * *',  $c$SELECT public.deactivate_expired_trials()$c$);
SELECT cron.schedule('planiflow-deactivate-subscriptions', '10 3 * * *', $c$SELECT public.deactivate_expired_subscriptions()$c$);
SELECT cron.schedule('planiflow-cleanup-orphan-journal',   '0 8 * * 0',  $c$SELECT public.cleanup_orphan_journal_entries()$c$);

COMMIT;
