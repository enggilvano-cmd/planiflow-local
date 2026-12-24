-- =============================================================================
-- Testes da migração 20261224120000_schedule_check_subscriptions.sql (banco DESCARTÁVEL)
-- =============================================================================
\set ON_ERROR_STOP 1

DO $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM cron.job WHERE jobname = 'planiflow-check-subscriptions';
  IF NOT FOUND THEN RAISE EXCEPTION 'FALHA 1: trabalho não agendado'; END IF;
  IF r.schedule <> '0 12 * * *' OR r.command NOT LIKE '%invoke_scheduled_function(''check-subscriptions'')%' THEN
    RAISE EXCEPTION 'FALHA 1b: % / %', r.schedule, r.command; END IF;
  RAISE NOTICE 'OK 1 (agendado todo dia às 12h UTC = 9h de Brasília)';
END $$;

-- reaplicar a migração não duplica
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'planiflow-check-subscriptions') THEN
    PERFORM cron.unschedule('planiflow-check-subscriptions');
  END IF;
END $$;
SELECT cron.schedule('planiflow-check-subscriptions', '0 12 * * *', $$SELECT public.invoke_scheduled_function('check-subscriptions')$$);
DO $$ BEGIN
  IF (SELECT count(*) FROM cron.job WHERE jobname = 'planiflow-check-subscriptions') <> 1 THEN RAISE EXCEPTION 'FALHA 2: duplicou'; END IF;
  RAISE NOTICE 'OK 2 (reaplicar não duplica)';
END $$;

\echo '=== TODOS OS TESTES PASSARAM ==='
