-- =============================================================================
-- Testes da migração 20261223000000_profile_and_role_rpcs.sql (banco DESCARTÁVEL)
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES
  ('aaaaaaaa-0000-0000-0000-0000000000a1','admin@x'),
  ('bbbbbbbb-0000-0000-0000-0000000000b2','novo-email@x'),
  ('cccccccc-0000-0000-0000-0000000000c3','c@x') ON CONFLICT DO NOTHING;
DELETE FROM user_roles WHERE user_id IN ('aaaaaaaa-0000-0000-0000-0000000000a1','bbbbbbbb-0000-0000-0000-0000000000b2','cccccccc-0000-0000-0000-0000000000c3');
DELETE FROM profiles WHERE user_id IN ('aaaaaaaa-0000-0000-0000-0000000000a1','bbbbbbbb-0000-0000-0000-0000000000b2','cccccccc-0000-0000-0000-0000000000c3');
INSERT INTO profiles(user_id,email,full_name,is_active) VALUES
  ('aaaaaaaa-0000-0000-0000-0000000000a1','admin@x','Admin',true),
  ('bbbbbbbb-0000-0000-0000-0000000000b2','antigo@x','Usuário B',true),
  ('cccccccc-0000-0000-0000-0000000000c3','c@x','C',true);
INSERT INTO user_roles(user_id,role) VALUES
  ('aaaaaaaa-0000-0000-0000-0000000000a1','admin'),
  ('bbbbbbbb-0000-0000-0000-0000000000b2','user'),
  ('cccccccc-0000-0000-0000-0000000000c3','trial');

\echo '--- 0) controle: UPDATE direto do próprio perfil por usuário comum NÃO grava (causa do bug)'
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"bbbbbbbb-0000-0000-0000-0000000000b2","role":"authenticated"}',false);
UPDATE profiles SET full_name='Tentativa direta' WHERE user_id='bbbbbbbb-0000-0000-0000-0000000000b2';
DO $$ BEGIN
  IF (SELECT full_name FROM profiles WHERE user_id='bbbbbbbb-0000-0000-0000-0000000000b2') = 'Tentativa direta' THEN
    RAISE EXCEPTION 'controle inesperado: update direto gravou';
  END IF;
  RAISE NOTICE 'OK 0 (update direto: 0 linhas, sem erro — reproduz o bug)';
END $$;

\echo '--- 4) update_own_profile'
SELECT update_own_profile('  Beatriz Souza  ');
DO $$ DECLARE r record; BEGIN
  SELECT full_name, email, is_active INTO r FROM profiles WHERE user_id='bbbbbbbb-0000-0000-0000-0000000000b2';
  IF r.full_name <> 'Beatriz Souza' THEN RAISE EXCEPTION 'FALHA 4a: nome %', r.full_name; END IF;
  IF r.email <> 'novo-email@x' THEN RAISE EXCEPTION 'FALHA 4b: email não sincronizado %', r.email; END IF;
  RAISE NOTICE 'OK 4a/4b (nome salvo, e-mail sincronizado com auth.users)';
END $$;
DO $$ BEGIN
  PERFORM update_own_profile('   ');
  RAISE EXCEPTION 'FALHA 4c: nome vazio aceito';
EXCEPTION WHEN SQLSTATE '22023' THEN RAISE NOTICE 'OK 4c (nome vazio recusado)';
END $$;
DO $$ BEGIN
  IF (SELECT full_name FROM profiles WHERE user_id='cccccccc-0000-0000-0000-0000000000c3') <> 'C' THEN
    RAISE EXCEPTION 'FALHA 4d: alterou outro usuário';
  END IF;
  RAISE NOTICE 'OK 4d (só o próprio perfil)';
END $$;

\echo '--- 5) admin_set_user_role'
DO $$ BEGIN
  PERFORM admin_set_user_role('cccccccc-0000-0000-0000-0000000000c3','admin');
  RAISE EXCEPTION 'FALHA 5a: não-admin trocou papel';
EXCEPTION WHEN SQLSTATE '42501' THEN RAISE NOTICE 'OK 5a (não-admin recusado)';
END $$;

SELECT set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-0000000000a1","role":"authenticated"}',false);
SELECT admin_set_user_role('cccccccc-0000-0000-0000-0000000000c3','subscriber');
DO $$ BEGIN
  IF (SELECT array_agg(role::text) FROM user_roles WHERE user_id='cccccccc-0000-0000-0000-0000000000c3') <> ARRAY['subscriber'] THEN
    RAISE EXCEPTION 'FALHA 5b';
  END IF;
  RAISE NOTICE 'OK 5b (papel trocado, exatamente um)';
END $$;

DO $$ BEGIN
  PERFORM admin_set_user_role('aaaaaaaa-0000-0000-0000-0000000000a1','user');
  RAISE EXCEPTION 'FALHA 5c: admin se rebaixou';
EXCEPTION WHEN SQLSTATE '42501' THEN RAISE NOTICE 'OK 5c (auto-rebaixamento recusado: %)', SQLERRM;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM user_roles WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1' AND role='admin') THEN
    RAISE EXCEPTION 'FALHA 5d: admin perdeu o papel';
  END IF;
  RAISE NOTICE 'OK 5d (admin continua admin)';
END $$;

DO $$ BEGIN
  PERFORM admin_set_user_role('dddddddd-0000-0000-0000-0000000000d4','user');
  RAISE EXCEPTION 'FALHA 5e';
EXCEPTION WHEN SQLSTATE 'P0002' THEN RAISE NOTICE 'OK 5e (usuário inexistente)';
END $$;

-- enum inválido falha ANTES de apagar (cast no parâmetro) e nada muda
DO $$ BEGIN
  PERFORM admin_set_user_role('cccccccc-0000-0000-0000-0000000000c3','superuser'::user_role);
  RAISE EXCEPTION 'FALHA 5f';
EXCEPTION WHEN invalid_text_representation THEN RAISE NOTICE 'OK 5f (papel inválido)';
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM user_roles WHERE user_id='cccccccc-0000-0000-0000-0000000000c3' AND role='subscriber') THEN
    RAISE EXCEPTION 'FALHA 5g: ficou sem papel';
  END IF;
  RAISE NOTICE 'OK 5g (não ficou sem papel)';
END $$;
RESET ROLE;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM audit_logs WHERE action='user_role_updated' AND resource_id='cccccccc-0000-0000-0000-0000000000c3'
                 AND old_values->>'role'='trial' AND new_values->>'role'='subscriber') THEN
    RAISE EXCEPTION 'FALHA 5h: sem registro de auditoria';
  END IF;
  IF has_function_privilege('anon','public.admin_set_user_role(uuid,user_role)','execute')
     OR has_function_privilege('anon','public.update_own_profile(text)','execute') THEN
    RAISE EXCEPTION 'FALHA 5i: anon pode executar';
  END IF;
  RAISE NOTICE 'OK 5h/5i (auditoria registrada; anon sem acesso)';
END $$;

\echo '=== TODOS OS TESTES PASSARAM ==='
