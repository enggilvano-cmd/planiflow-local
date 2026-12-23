-- =============================================================================
-- Testes da migração 20261223090000_account_credit_limit_reais.sql (banco DESCARTÁVEL)
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x') ON CONFLICT DO NOTHING;

-- app antigo: grava centavos
INSERT INTO accounts(id,user_id,name,type,balance,limit_amount) VALUES
  ('aaaaaaaa-4444-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Antigo','credit',0,800000);
-- app novo: grava reais
INSERT INTO accounts(id,user_id,name,type,balance,credit_limit) VALUES
  ('aaaaaaaa-4444-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000a1','Novo','credit',0,1234.56);
-- sem limite
INSERT INTO accounts(id,user_id,name,type,balance) VALUES
  ('aaaaaaaa-4444-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-0000000000a1','Sem','checking',0);

CREATE TEMP VIEW l AS SELECT name, limit_amount, credit_limit FROM accounts WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1';

DO $$ BEGIN
  IF (SELECT credit_limit FROM l WHERE name='Antigo') <> 8000 THEN RAISE EXCEPTION 'FALHA 1a'; END IF;
  IF (SELECT limit_amount FROM l WHERE name='Novo') <> 123456 THEN RAISE EXCEPTION 'FALHA 1b'; END IF;
  IF (SELECT credit_limit FROM l WHERE name='Sem') IS NOT NULL THEN RAISE EXCEPTION 'FALHA 1c'; END IF;
  RAISE NOTICE 'OK 1 (insert pelos dois lados)';
END $$;

UPDATE accounts SET limit_amount = 150000 WHERE name='Antigo';       -- app antigo edita
UPDATE accounts SET credit_limit = 2000 WHERE name='Novo';           -- app novo edita
UPDATE accounts SET name = 'Novo renomeado' WHERE name='Novo';       -- edição sem limite
DO $$ BEGIN
  IF (SELECT credit_limit FROM l WHERE name='Antigo') <> 1500 THEN RAISE EXCEPTION 'FALHA 2a'; END IF;
  IF (SELECT limit_amount FROM l WHERE name='Novo renomeado') <> 200000 THEN RAISE EXCEPTION 'FALHA 2b'; END IF;
  IF (SELECT credit_limit FROM l WHERE name='Novo renomeado') <> 2000 THEN RAISE EXCEPTION 'FALHA 2c'; END IF;
  RAISE NOTICE 'OK 2 (update pelos dois lados)';
END $$;

UPDATE accounts SET credit_limit = NULL WHERE name='Antigo';
DO $$ BEGIN
  IF (SELECT limit_amount FROM l WHERE name='Antigo') IS NOT NULL THEN RAISE EXCEPTION 'FALHA 3'; END IF;
  RAISE NOTICE 'OK 3 (remover limite)';
END $$;

\echo '=== TODOS OS TESTES PASSARAM ==='
