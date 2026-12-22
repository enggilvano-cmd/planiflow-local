-- Testes da migração 20261222040000_profiles_no_self_insert.sql (banco DESCARTÁVEL)
\set ON_ERROR_STOP 1

\echo '--- 1) Cadastro (gatilho) continua criando o perfil'
INSERT INTO auth.users(id,email) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','novo@x');
DO $$
DECLARE v int;
BEGIN
  SELECT count(*) INTO v FROM profiles WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1';
  IF v <> 1 THEN RAISE EXCEPTION 'FALHA 1: gatilho não criou o perfil (%)', v; END IF;
  RAISE NOTICE 'OK 1 (perfil criado pelo gatilho)';
END $$;

\echo '--- 2) Usuário SEM perfil não consegue criar um com assinatura escolhida'
-- simula o cenário de risco: gatilho falhou, usuário sem perfil
DELETE FROM profiles WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1';
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-0000000000a1","role":"authenticated"}',false);
DO $$
BEGIN
  INSERT INTO profiles(user_id,email,is_active,subscription_expires_at)
  VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','novo@x',true,'2099-12-31');
  RAISE EXCEPTION 'FALHA 2: usuário criou o próprio perfil com assinatura até 2099';
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'OK 2 (inserção recusada pela RLS)';
END $$;
RESET ROLE;

\echo '--- 3) Usuário continua lendo o próprio perfil'
INSERT INTO profiles(user_id,email,is_active) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','novo@x',true);
SET ROLE authenticated;
DO $$
DECLARE v int;
BEGIN
  SELECT count(*) INTO v FROM profiles;
  IF v <> 1 THEN RAISE EXCEPTION 'FALHA 3: leitura do próprio perfil (%)', v; END IF;
  RAISE NOTICE 'OK 3 (lê o próprio perfil)';
END $$;
RESET ROLE;

\echo '=== TODOS OS TESTES PASSARAM ==='
