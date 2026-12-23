-- =============================================================================
-- Auditoria 2 (22/12/2026), item 6
--
-- 5 tabelas com user_id não tinham chave estrangeira para auth.users. Ao
-- excluir um usuário, as linhas dele ficavam para trás (achado: 3 inscrições
-- push de um usuário já excluído — que o envio de push ainda tentaria usar).
-- Remove essas órfãs e cria FK com ON DELETE CASCADE (mesmo padrão das demais).
-- Idempotente.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  t text;
  n int;
BEGIN
  FOREACH t IN ARRAY ARRAY['push_subscriptions','notification_settings','period_closures','chart_of_accounts','journal_entries'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN
      CONTINUE;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = ('public.' || t)::regclass AND conname = t || '_user_id_auth_fkey'
    ) THEN
      CONTINUE;
    END IF;

    EXECUTE format(
      'DELETE FROM public.%I x WHERE NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = x.user_id)', t);
    GET DIAGNOSTICS n = ROW_COUNT;
    RAISE NOTICE '%: % linha(s) órfã(s) removida(s)', t, n;

    EXECUTE format(
      'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE',
      t, t || '_user_id_auth_fkey');
  END LOOP;
END $$;

COMMIT;
