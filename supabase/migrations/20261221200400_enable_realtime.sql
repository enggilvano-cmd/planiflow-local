-- =============================================================================
-- Reativa o Realtime (perdido na migração Cloud -> self-hosted)
--
-- A publicação supabase_realtime existia, mas sem nenhuma tabela: o app nunca
-- recebia eventos de mudança (useRealtimeSubscription) e as telas só
-- atualizavam ao recarregar. O RLS continua valendo para os eventos.
-- Idempotente.
-- =============================================================================

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['transactions', 'accounts', 'categories'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    END IF;
  END LOOP;
END;
$$;
