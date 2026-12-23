-- =============================================================================
-- Testes da migração 20261223100000_drop_account_limit_amount.sql (banco DESCARTÁVEL)
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x') ON CONFLICT DO NOTHING;
INSERT INTO user_settings(user_id, currency, theme, language) VALUES
  ('aaaaaaaa-0000-0000-0000-0000000000a1','BRL','light','pt-BR') ON CONFLICT DO NOTHING;

\echo '--- 1) coluna e gatilho removidos'
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='accounts' AND column_name='limit_amount')
    THEN RAISE EXCEPTION 'FALHA 1a: limit_amount ainda existe'; END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_sync_account_credit_limit') THEN RAISE EXCEPTION 'FALHA 1b: gatilho ainda existe'; END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname='sync_account_credit_limit') THEN RAISE EXCEPTION 'FALHA 1c: função ainda existe'; END IF;
  RAISE NOTICE 'OK 1';
END $$;

SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-0000000000a1","role":"authenticated"}',false);

\echo '--- 2) backup ANTIGO (só limit_amount, centavos) é convertido para reais'
DO $$
DECLARE r jsonb;
BEGIN
  r := restore_user_backup('{"accounts":[
      {"id":"old1","name":"Cartão antigo","type":"credit","balance":0,"limit_amount":800000,"closing_date":5,"due_date":12},
      {"id":"old2","name":"Corrente antiga","type":"checking","balance":10,"limit_amount":123456},
      {"id":"old3","name":"Sem limite","type":"savings","balance":1,"limit_amount":null}
    ],"categories":[],"transactions":[]}'::jsonb);
  IF (SELECT credit_limit FROM accounts WHERE name='Cartão antigo') <> 8000 THEN RAISE EXCEPTION 'FALHA 2a'; END IF;
  IF (SELECT credit_limit FROM accounts WHERE name='Corrente antiga') <> 1234.56 THEN RAISE EXCEPTION 'FALHA 2b'; END IF;
  IF (SELECT credit_limit FROM accounts WHERE name='Sem limite') IS NOT NULL THEN RAISE EXCEPTION 'FALHA 2c'; END IF;
  RAISE NOTICE 'OK 2 %', r;
END $$;

\echo '--- 3) backup NOVO (credit_limit; com ou sem limit_amount junto) usa credit_limit'
DO $$
DECLARE r jsonb;
BEGIN
  r := restore_user_backup('{"accounts":[
      {"id":"n1","name":"Cartão novo","type":"credit","balance":0,"credit_limit":2500.5},
      {"id":"n2","name":"Transição","type":"credit","balance":0,"credit_limit":1500,"limit_amount":150000}
    ],"categories":[],"transactions":[]}'::jsonb);
  IF (SELECT count(*) FROM accounts) <> 2 THEN RAISE EXCEPTION 'FALHA 3a: deveria substituir as contas'; END IF;
  IF (SELECT credit_limit FROM accounts WHERE name='Cartão novo') <> 2500.5 THEN RAISE EXCEPTION 'FALHA 3b'; END IF;
  IF (SELECT credit_limit FROM accounts WHERE name='Transição') <> 1500 THEN RAISE EXCEPTION 'FALHA 3c'; END IF;
  RAISE NOTICE 'OK 3 %', r;
END $$;

\echo '=== TODOS OS TESTES PASSARAM ==='
