-- =============================================================================
-- Avisos de fim do teste grátis / da assinatura pelo servidor
--
-- A função check-subscriptions (notificação no aparelho) nunca era agendada:
-- dos trabalhos do pg_cron ela não constava, então não rodava. Agora roda
-- todo dia às 9h de Brasília (12h UTC) e avisa ao entrar em cada faixa
-- (30, 7 e 3 dias, amanhã, hoje e no dia seguinte ao vencimento).
--
-- Depende da função publicada no servidor (volumes/functions/check-subscriptions)
-- e das chaves VAPID no ambiente das funções; sem elas a função responde erro
-- e nada é enviado (o aviso dentro do app continua funcionando).
-- Idempotente.
-- =============================================================================

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'planiflow-check-subscriptions') THEN
    PERFORM cron.unschedule('planiflow-check-subscriptions');
  END IF;
END $$;

SELECT cron.schedule('planiflow-check-subscriptions', '0 12 * * *',
  $$SELECT public.invoke_scheduled_function('check-subscriptions')$$);

COMMIT;
