-- =============================================================================
-- Testes da migração 20261224110000_mfa_required.sql (banco DESCARTÁVEL)
-- m1: tem verificação em duas etapas ativada | n2: não tem
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES
  ('11111111-0000-0000-0000-0000000000a1','m@x'),
  ('22222222-0000-0000-0000-0000000000b2','n@x') ON CONFLICT DO NOTHING;
DELETE FROM user_roles WHERE user_id IN ('11111111-0000-0000-0000-0000000000a1','22222222-0000-0000-0000-0000000000b2');
DELETE FROM profiles   WHERE user_id IN ('11111111-0000-0000-0000-0000000000a1','22222222-0000-0000-0000-0000000000b2');
INSERT INTO profiles(user_id,email,full_name,is_active) VALUES
  ('11111111-0000-0000-0000-0000000000a1','m@x','M',true),
  ('22222222-0000-0000-0000-0000000000b2','n@x','N',true);
INSERT INTO user_roles(user_id,role) VALUES
  ('11111111-0000-0000-0000-0000000000a1','user'),
  ('22222222-0000-0000-0000-0000000000b2','user');
INSERT INTO accounts(id,user_id,name,type,balance) VALUES
  ('11111111-1111-0000-0000-000000000001','11111111-0000-0000-0000-0000000000a1','Conta M','checking',0),
  ('22222222-1111-0000-0000-000000000001','22222222-0000-0000-0000-0000000000b2','Conta N','checking',0);
-- m1 tem um fator verificado; n2 só um fator NÃO verificado (cadastro abandonado)
INSERT INTO auth.mfa_factors(user_id,status) VALUES
  ('11111111-0000-0000-0000-0000000000a1','verified'),
  ('22222222-0000-0000-0000-0000000000b2','unverified');

SET ROLE authenticated;

-- 1) m1 só com a senha (aal1): não lê dados, não grava, não usa RPC; perfil segue legível
SELECT set_config('request.jwt.claims','{"sub":"11111111-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal1"}',false);
DO $$
DECLARE r record; v_err text;
BEGIN
  IF NOT mfa_pending() THEN RAISE EXCEPTION 'FALHA 1a: deveria estar pendente'; END IF;
  IF (SELECT count(*) FROM accounts) <> 0 THEN RAISE EXCEPTION 'FALHA 1b: leu contas só com a senha'; END IF;
  BEGIN
    INSERT INTO categories(user_id,name,type) VALUES ('11111111-0000-0000-0000-0000000000a1','Cat','expense');
    RAISE EXCEPTION 'FALHA 1c: gravou só com a senha';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    SELECT * INTO r FROM atomic_create_transaction('11111111-0000-0000-0000-0000000000a1','x',10,'2026-12-01','expense',NULL,'11111111-1111-0000-0000-000000000001','completed');
    v_err := coalesce(r.error_message, 'sucesso');
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  IF v_err NOT ILIKE '%Two-factor verification required%' THEN RAISE EXCEPTION 'FALHA 1d: RPC respondeu %', v_err; END IF;
  IF (SELECT count(*) FROM profiles WHERE user_id = '11111111-0000-0000-0000-0000000000a1') <> 1 THEN RAISE EXCEPTION 'FALHA 1e: perfil ilegível'; END IF;
  RAISE NOTICE 'OK 1 (só com a senha: sem dados nem gravação; RPC pede a 2ª etapa; perfil legível)';
END $$;

-- 2) m1 com a segunda etapa (aal2): tudo normal
SELECT set_config('request.jwt.claims','{"sub":"11111111-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal2"}',false);
DO $$
DECLARE r record;
BEGIN
  IF mfa_pending() THEN RAISE EXCEPTION 'FALHA 2a'; END IF;
  IF (SELECT count(*) FROM accounts) <> 1 THEN RAISE EXCEPTION 'FALHA 2b: não vê a própria conta'; END IF;
  SELECT * INTO r FROM atomic_create_transaction('11111111-0000-0000-0000-0000000000a1','x',10,'2026-12-01','expense',NULL,'11111111-1111-0000-0000-000000000001','completed');
  IF NOT r.success THEN RAISE EXCEPTION 'FALHA 2c: %', r.error_message; END IF;
  RAISE NOTICE 'OK 2 (com a 2ª etapa: lê, grava e usa RPC)';
END $$;

-- 3) n2 sem verificação ativada (fator não verificado não conta): aal1 funciona
SELECT set_config('request.jwt.claims','{"sub":"22222222-0000-0000-0000-0000000000b2","role":"authenticated","aal":"aal1"}',false);
DO $$
DECLARE r record;
BEGIN
  IF mfa_pending() THEN RAISE EXCEPTION 'FALHA 3a: fator não verificado contou'; END IF;
  IF (SELECT count(*) FROM accounts) <> 1 THEN RAISE EXCEPTION 'FALHA 3b'; END IF;
  SELECT * INTO r FROM atomic_create_transaction('22222222-0000-0000-0000-0000000000b2','x',10,'2026-12-01','expense',NULL,'22222222-1111-0000-0000-000000000001','completed');
  IF NOT r.success THEN RAISE EXCEPTION 'FALHA 3c: %', r.error_message; END IF;
  RAISE NOTICE 'OK 3 (sem a verificação ativada: nada muda)';
END $$;

-- 4) sem o campo aal no token (sessões antigas) conta como aal1
SELECT set_config('request.jwt.claims','{"sub":"11111111-0000-0000-0000-0000000000a1","role":"authenticated"}',false);
DO $$ BEGIN
  IF NOT mfa_pending() OR (SELECT count(*) FROM accounts) <> 0 THEN RAISE EXCEPTION 'FALHA 4'; END IF;
  RAISE NOTICE 'OK 4 (token sem aal = só a senha)';
END $$;

RESET ROLE;
-- 5) chamadas internas (sem usuário: cron, service_role) não são afetadas
SELECT set_config('request.jwt.claims','{}',false);
DO $$ BEGIN
  IF mfa_pending() THEN RAISE EXCEPTION 'FALHA 5'; END IF;
  RAISE NOTICE 'OK 5 (sem usuário: não se aplica)';
END $$;

\echo '=== TODOS OS TESTES PASSARAM ==='
