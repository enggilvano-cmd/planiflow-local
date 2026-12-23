-- =============================================================================
-- Auditoria 2 (23/12/2026): rotinas agendadas que nunca rodavam
--
-- O app oferece backup agendado e lembretes de contas/faturas, mas nada
-- chamava as Edge Functions. Agora o pg_cron chama via pg_net:
--   - generate-scheduled-backup: de hora em hora (só gera os vencidos)
--   - send-bill-reminders: todo dia 23:00 UTC = 20:00 em Brasília
--     (horário padrão de notification_settings)
--   - cleanup-old-backups: domingo 07:00 UTC (a tela promete apagar +30 dias)
--
-- Pré-requisito (fora do repositório, segredo não versionado), no Vault:
--   select vault.create_secret('<CRON_SECRET do .env>', 'planiflow_cron_secret');
--   select vault.create_secret('http://kong:8000/functions/v1', 'planiflow_functions_url');
-- Idempotente (cron.schedule com nome atualiza o job existente).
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
  IF p_function NOT IN ('generate-scheduled-backup', 'send-bill-reminders', 'cleanup-old-backups') THEN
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

SELECT cron.schedule('planiflow-scheduled-backups', '15 * * * *',
  $$SELECT public.invoke_scheduled_function('generate-scheduled-backup')$$);
SELECT cron.schedule('planiflow-bill-reminders', '0 23 * * *',
  $$SELECT public.invoke_scheduled_function('send-bill-reminders')$$);
SELECT cron.schedule('planiflow-cleanup-old-backups', '0 7 * * 0',
  $$SELECT public.invoke_scheduled_function('cleanup-old-backups')$$);

COMMIT;
