-- =============================================================================
-- Testes da migração 20261223030000_lock_journal_and_audit.sql (banco DESCARTÁVEL)
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES
  ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x'),
  ('bbbbbbbb-0000-0000-0000-0000000000b2','b@x') ON CONFLICT DO NOTHING;
INSERT INTO audit_logs(user_id, action, resource_type) VALUES ('bbbbbbbb-0000-0000-0000-0000000000b2','registro_de_b','x');

DO $$ BEGIN
  IF has_function_privilege('anon','public.migrate_existing_transactions_to_journal()','execute')
     OR has_function_privilege('authenticated','public.migrate_existing_transactions_to_journal()','execute') THEN
    RAISE EXCEPTION 'FALHA 1: migração contábil ainda pública';
  END IF;
  IF has_function_privilege('anon','public.validate_double_entry(uuid)','execute')
     OR has_function_privilege('anon','public.verify_journal_entries_balance(uuid)','execute') THEN
    RAISE EXCEPTION 'FALHA 1b: conferência contábil liberada para anon';
  END IF;
  RAISE NOTICE 'OK 1 (funções contábeis fechadas)';
END $$;

SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-0000000000a1","role":"authenticated"}',false);

DO $$ BEGIN
  INSERT INTO audit_logs(user_id, action, resource_type) VALUES ('bbbbbbbb-0000-0000-0000-0000000000b2','forjado','x');
  RAISE EXCEPTION 'FALHA 2: gravou registro em nome de outro usuário';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'OK 2 (registro em nome de outro recusado)';
END $$;

INSERT INTO audit_logs(user_id, action, resource_type) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','meu','x');
SELECT log_user_activity('aaaaaaaa-0000-0000-0000-0000000000a1','via_funcao','x', NULL, NULL, NULL);

DO $$ BEGIN
  IF (SELECT count(*) FROM audit_logs) <> 2 THEN
    RAISE EXCEPTION 'FALHA 3: vê % registros (esperado só os 2 próprios)', (SELECT count(*) FROM audit_logs);
  END IF;
  IF EXISTS (SELECT 1 FROM audit_logs WHERE action = 'registro_de_b') THEN RAISE EXCEPTION 'FALHA 3b: vê registro de outro'; END IF;
  RAISE NOTICE 'OK 3 (vê só os próprios; gravação própria e via função funcionam)';
END $$;
RESET ROLE;

\echo '=== TODOS OS TESTES PASSARAM ==='
