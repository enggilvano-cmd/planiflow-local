-- =============================================================================
-- Deixa o agendamento chamar check-subscriptions
--
-- invoke_scheduled_function() só aceita uma lista fixa de funções. A migração
-- 20261224120000 agendou check-subscriptions, mas ela não estava na lista:
-- o trabalho diário falharia com "Função não agendável". Mesmo corpo de
-- 20261223050000, com check-subscriptions incluída. Idempotente.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.invoke_scheduled_function(p_function text)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, vault, net
AS $$
DECLARE
  v_secret text;
  v_base   text;
BEGIN
  IF p_function NOT IN ('generate-scheduled-backup', 'send-bill-reminders', 'cleanup-old-backups', 'check-subscriptions') THEN
    RAISE EXCEPTION 'Função não agendável: %', p_function USING ERRCODE = '22023';
  END IF;

  SELECT decrypted_secret INTO v_secret FROM vault.decrypted_secrets WHERE name = 'planiflow_cron_secret';
  SELECT decrypted_secret INTO v_base   FROM vault.decrypted_secrets WHERE name = 'planiflow_functions_url';
  IF v_secret IS NULL OR v_base IS NULL THEN
    RAISE EXCEPTION 'Vault sem planiflow_cron_secret/planiflow_functions_url' USING ERRCODE = '55000';
  END IF;

  RETURN net.http_post(
    url := v_base || '/' || p_function,
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret),
    timeout_milliseconds := 300000
  );
END;
$$;

REVOKE ALL ON FUNCTION public.invoke_scheduled_function(text) FROM PUBLIC, anon, authenticated;

COMMIT;
