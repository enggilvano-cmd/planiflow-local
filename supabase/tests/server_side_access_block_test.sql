-- =============================================================================
-- Testes da migração 20261223060000_server_side_access_block.sql (banco DESCARTÁVEL)
-- =============================================================================
\set ON_ERROR_STOP 1

-- a1 admin ativo | b2 trial no prazo | c3 trial vencido | d4 user desativado
INSERT INTO auth.users(id,email) VALUES
  ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x'),
  ('bbbbbbbb-0000-0000-0000-0000000000b2','b@x'),
  ('cccccccc-0000-0000-0000-0000000000c3','c@x'),
  ('dddddddd-0000-0000-0000-0000000000d4','d@x') ON CONFLICT DO NOTHING;
DELETE FROM user_roles WHERE user_id::text ~ '^(aaaaaaaa|bbbbbbbb|cccccccc|dddddddd)-';
DELETE FROM profiles   WHERE user_id::text ~ '^(aaaaaaaa|bbbbbbbb|cccccccc|dddddddd)-';
INSERT INTO profiles(user_id,email,full_name,is_active,trial_expires_at) VALUES
  ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x','A',true, now() - interval '1 year'),
  ('bbbbbbbb-0000-0000-0000-0000000000b2','b@x','B',true, now() + interval '5 days'),
  ('cccccccc-0000-0000-0000-0000000000c3','c@x','C',true, now() - interval '1 day'),
  ('dddddddd-0000-0000-0000-0000000000d4','d@x','D',false, NULL);
INSERT INTO user_roles(user_id,role) VALUES
  ('aaaaaaaa-0000-0000-0000-0000000000a1','admin'),
  ('bbbbbbbb-0000-0000-0000-0000000000b2','trial'),
  ('cccccccc-0000-0000-0000-0000000000c3','trial'),
  ('dddddddd-0000-0000-0000-0000000000d4','user');
INSERT INTO accounts(id,user_id,name,type,balance) VALUES
  ('aaaaaaaa-1111-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Conta A','checking',0),
  ('bbbbbbbb-1111-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-0000000000b2','Conta B','checking',0),
  ('cccccccc-1111-0000-0000-000000000001','cccccccc-0000-0000-0000-0000000000c3','Conta C','checking',0),
  ('dddddddd-1111-0000-0000-000000000001','dddddddd-0000-0000-0000-0000000000d4','Conta D','checking',0)
  ON CONFLICT DO NOTHING;

DO $$ BEGIN
  IF NOT has_active_access('aaaaaaaa-0000-0000-0000-0000000000a1') THEN RAISE EXCEPTION 'FALHA 1a: admin'; END IF;
  IF NOT has_active_access('bbbbbbbb-0000-0000-0000-0000000000b2') THEN RAISE EXCEPTION 'FALHA 1b: trial no prazo'; END IF;
  IF has_active_access('cccccccc-0000-0000-0000-0000000000c3') THEN RAISE EXCEPTION 'FALHA 1c: trial vencido'; END IF;
  IF has_active_access('dddddddd-0000-0000-0000-0000000000d4') THEN RAISE EXCEPTION 'FALHA 1d: desativado'; END IF;
  RAISE NOTICE 'OK 1 (regra igual à do app)';
END $$;

SET ROLE authenticated;

-- 2) Trial no prazo: lê, grava e usa RPC normalmente
SELECT set_config('request.jwt.claims','{"sub":"bbbbbbbb-0000-0000-0000-0000000000b2","role":"authenticated"}',false);
DO $$ BEGIN
  IF (SELECT count(*) FROM accounts) <> 1 THEN RAISE EXCEPTION 'FALHA 2a: não vê a própria conta'; END IF;
  INSERT INTO categories(user_id,name,type) VALUES ('bbbbbbbb-0000-0000-0000-0000000000b2','Cat B','expense');
  PERFORM atomic_create_transaction('bbbbbbbb-0000-0000-0000-0000000000b2','Compra',10,current_date,'expense',NULL,
    'bbbbbbbb-1111-0000-0000-000000000001','completed',NULL,false);
  PERFORM get_transactions_totals('bbbbbbbb-0000-0000-0000-0000000000b2','all','all','all','all','all',NULL,NULL,NULL,NULL,NULL,'all',false);
  IF has_active_access('aaaaaaaa-0000-0000-0000-0000000000a1') THEN RAISE EXCEPTION 'FALHA 2b: consultou outra conta'; END IF;
  RAISE NOTICE 'OK 2 (conta ativa funciona; não consulta status alheio)';
END $$;

-- 3) Trial vencido: perfil visível, dados bloqueados
SELECT set_config('request.jwt.claims','{"sub":"cccccccc-0000-0000-0000-0000000000c3","role":"authenticated"}',false);
DO $$ BEGIN
  IF (SELECT count(*) FROM profiles) <> 1 THEN RAISE EXCEPTION 'FALHA 3a: perfil deveria continuar visível'; END IF;
  IF (SELECT count(*) FROM user_roles) <> 1 THEN RAISE EXCEPTION 'FALHA 3a2: papel deveria continuar visível'; END IF;
  IF (SELECT count(*) FROM accounts) <> 0 THEN RAISE EXCEPTION 'FALHA 3b: leu contas com trial vencido'; END IF;
  BEGIN
    INSERT INTO categories(user_id,name,type) VALUES ('cccccccc-0000-0000-0000-0000000000c3','Cat C','expense');
    RAISE EXCEPTION 'FALHA 3c: gravou com trial vencido';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  -- esta RPC devolve success=false com a mensagem em vez de lançar
  IF (SELECT success FROM atomic_create_transaction('cccccccc-0000-0000-0000-0000000000c3','Compra',10,current_date,'expense',NULL,
      'cccccccc-1111-0000-0000-000000000001','completed',NULL,false)) THEN
    RAISE EXCEPTION 'FALHA 3d: RPC aceitou trial vencido';
  END IF;
  BEGIN
    PERFORM get_transactions_totals('cccccccc-0000-0000-0000-0000000000c3','all','all','all','all','all',NULL,NULL,NULL,NULL,NULL,'all',false);
    RAISE EXCEPTION 'FALHA 3e: totais com trial vencido';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  DECLARE r record; BEGIN
    SELECT * INTO r FROM atomic_delete_transaction('cccccccc-0000-0000-0000-0000000000c3', gen_random_uuid(), 'current');
    IF r.success OR r.message NOT LIKE 'Account inactive%' THEN
      RAISE EXCEPTION 'FALHA 3f: exclusão com trial vencido: %', r.message;
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  RAISE NOTICE 'OK 3 (trial vencido: vê perfil, não lê/grava dados nem usa RPC)';
END $$;

-- 4) Usuário desativado: idem
SELECT set_config('request.jwt.claims','{"sub":"dddddddd-0000-0000-0000-0000000000d4","role":"authenticated"}',false);
DO $$ BEGIN
  IF (SELECT count(*) FROM accounts) <> 0 THEN RAISE EXCEPTION 'FALHA 4a: desativado leu contas'; END IF;
  BEGIN
    PERFORM get_dashboard_metrics('dddddddd-0000-0000-0000-0000000000d4', NULL, NULL);
    RAISE EXCEPTION 'FALHA 4b: dashboard com conta desativada';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM restore_user_backup('{}'::jsonb);
    RAISE EXCEPTION 'FALHA 4c: restauração com conta desativada';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  RAISE NOTICE 'OK 4 (desativado bloqueado)';
END $$;

-- 5) Admin ativo vê o que já via
SELECT set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-0000000000a1","role":"authenticated"}',false);
DO $$ BEGIN
  IF (SELECT count(*) FROM accounts) <> 1 THEN RAISE EXCEPTION 'FALHA 5: admin'; END IF;
  IF has_active_access('cccccccc-0000-0000-0000-0000000000c3') THEN RAISE EXCEPTION 'FALHA 5b'; END IF;
  RAISE NOTICE 'OK 5 (admin normal; consulta status de outros)';
END $$;
RESET ROLE;

-- 6) Sem usuário (service_role/cron): não bloqueia
SELECT set_config('request.jwt.claims','{"role":"service_role"}',false);
DO $$ BEGIN
  PERFORM assert_active_access();
  PERFORM assert_user_access('cccccccc-0000-0000-0000-0000000000c3');
  RAISE NOTICE 'OK 6 (rotinas internas não afetadas)';
END $$;

\echo '=== TODOS OS TESTES PASSARAM ==='
