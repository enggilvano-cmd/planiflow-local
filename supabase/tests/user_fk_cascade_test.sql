-- =============================================================================
-- Testes da migração 20261223010000_user_fk_cascade.sql (banco DESCARTÁVEL)
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES ('eeeeeeee-0000-0000-0000-0000000000e5','e@x') ON CONFLICT DO NOTHING;
INSERT INTO push_subscriptions(user_id, endpoint, p256dh, auth) VALUES
  ('eeeeeeee-0000-0000-0000-0000000000e5','https://push.example/1','k','a');
INSERT INTO notification_settings(user_id) VALUES ('eeeeeeee-0000-0000-0000-0000000000e5');

DO $$ DECLARE n int; BEGIN
  SELECT count(*) INTO n FROM pg_constraint WHERE conname LIKE '%_user_id_auth_fkey' AND confdeltype = 'c';
  IF n <> 5 THEN RAISE EXCEPTION 'FALHA 1: % FKs com cascade (esperado 5)', n; END IF;
  RAISE NOTICE 'OK 1 (5 FKs com ON DELETE CASCADE)';
END $$;

DO $$ BEGIN
  INSERT INTO push_subscriptions(user_id, endpoint, p256dh, auth)
  VALUES ('ffffffff-0000-0000-0000-0000000000f6','https://push.example/2','k','a');
  RAISE EXCEPTION 'FALHA 2: aceitou usuário inexistente';
EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'OK 2 (usuário inexistente recusado)';
END $$;

DELETE FROM auth.users WHERE id = 'eeeeeeee-0000-0000-0000-0000000000e5';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM push_subscriptions WHERE user_id='eeeeeeee-0000-0000-0000-0000000000e5')
     OR EXISTS (SELECT 1 FROM notification_settings WHERE user_id='eeeeeeee-0000-0000-0000-0000000000e5') THEN
    RAISE EXCEPTION 'FALHA 3: linhas sobraram após excluir o usuário';
  END IF;
  RAISE NOTICE 'OK 3 (excluir o usuário remove as linhas dele)';
END $$;

\echo '=== TODOS OS TESTES PASSARAM ==='
