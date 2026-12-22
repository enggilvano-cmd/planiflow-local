-- =============================================================================
-- Testes da migração 20261222020000_tenant_integrity.sql
-- Banco DESCARTÁVEL (PG 15+): auth_stubs + schema + security_hardening + esta.
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/tenant_integrity_test.sql
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES
  ('aaaaaaaa-0000-0000-0000-00000000000a','a@x'),
  ('bbbbbbbb-0000-0000-0000-00000000000b','b@x') ON CONFLICT DO NOTHING;
INSERT INTO accounts(id,user_id,name,type,balance) VALUES
  ('a1000000-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-00000000000a','A corrente','checking',100),
  ('a2000000-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-00000000000a','A poupança','savings',0),
  ('b1000000-0000-0000-0000-00000000000b','bbbbbbbb-0000-0000-0000-00000000000b','B corrente','checking',100);
INSERT INTO categories(id,user_id,name,type) VALUES
  ('ca000000-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-00000000000a','A cat','expense'),
  ('cb000000-0000-0000-0000-00000000000b','bbbbbbbb-0000-0000-0000-00000000000b','B cat','expense');
INSERT INTO transactions(id,user_id,description,amount,date,type,account_id,status) VALUES
  ('7b000000-0000-0000-0000-00000000000b','bbbbbbbb-0000-0000-0000-00000000000b','tx de B',-1,'2026-12-01','expense','b1000000-0000-0000-0000-00000000000b','pending');

\echo '--- 1) Referências a registros de OUTRO usuário são recusadas'
DO $$
DECLARE
  cases text[][] := ARRAY[
    ARRAY['conta',          $q$INSERT INTO transactions(user_id,description,amount,date,type,account_id,status) VALUES ('aaaaaaaa-0000-0000-0000-00000000000a','x',-1,'2026-12-01','expense','b1000000-0000-0000-0000-00000000000b','pending')$q$],
    ARRAY['conta destino',  $q$INSERT INTO transactions(user_id,description,amount,date,type,account_id,to_account_id,status) VALUES ('aaaaaaaa-0000-0000-0000-00000000000a','x',-1,'2026-12-01','transfer','a1000000-0000-0000-0000-00000000000a','b1000000-0000-0000-0000-00000000000b','pending')$q$],
    ARRAY['categoria',      $q$INSERT INTO transactions(user_id,description,amount,date,type,account_id,category_id,status) VALUES ('aaaaaaaa-0000-0000-0000-00000000000a','x',-1,'2026-12-01','expense','a1000000-0000-0000-0000-00000000000a','cb000000-0000-0000-0000-00000000000b','pending')$q$],
    ARRAY['parent',         $q$INSERT INTO transactions(user_id,description,amount,date,type,account_id,parent_transaction_id,status) VALUES ('aaaaaaaa-0000-0000-0000-00000000000a','x',-1,'2026-12-01','expense','a1000000-0000-0000-0000-00000000000a','7b000000-0000-0000-0000-00000000000b','pending')$q$],
    ARRAY['linked',         $q$INSERT INTO transactions(user_id,description,amount,date,type,account_id,linked_transaction_id,status) VALUES ('aaaaaaaa-0000-0000-0000-00000000000a','x',-1,'2026-12-01','transfer','a1000000-0000-0000-0000-00000000000a','7b000000-0000-0000-0000-00000000000b','pending')$q$]
  ];
  i int;
BEGIN
  FOR i IN 1..array_length(cases, 1) LOOP
    BEGIN
      EXECUTE cases[i][2];
      RAISE EXCEPTION 'FALHA 1: % de outro usuário foi aceita', cases[i][1];
    EXCEPTION WHEN foreign_key_violation THEN
      RAISE NOTICE 'OK 1 (% de outro usuário recusada)', cases[i][1];
    END;
  END LOOP;
END $$;

\echo '--- 2) Mover transação existente para conta de outro usuário (UPDATE) é recusado'
INSERT INTO transactions(id,user_id,description,amount,date,type,account_id,category_id,status) VALUES
  ('7a000000-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-00000000000a','tx de A',-10,'2026-12-01','expense','a1000000-0000-0000-0000-00000000000a','ca000000-0000-0000-0000-00000000000a','completed');
DO $$
BEGIN
  UPDATE transactions SET account_id='b1000000-0000-0000-0000-00000000000b' WHERE id='7a000000-0000-0000-0000-00000000000a';
  RAISE EXCEPTION 'FALHA 2: UPDATE aceito';
EXCEPTION WHEN foreign_key_violation THEN
  RAISE NOTICE 'OK 2 (UPDATE para conta de outro recusado)';
END $$;

\echo '--- 3) Fluxos normais continuam funcionando (como usuário A, pelas RPCs)'
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-00000000000a","role":"authenticated"}',false);
DO $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM atomic_create_transaction('aaaaaaaa-0000-0000-0000-00000000000a','Café',5,'2026-12-02','expense','ca000000-0000-0000-0000-00000000000a','a1000000-0000-0000-0000-00000000000a','completed');
  IF NOT r.success THEN RAISE EXCEPTION 'FALHA 3a: %', r.error_message; END IF;
  SELECT * INTO r FROM atomic_create_transfer('aaaaaaaa-0000-0000-0000-00000000000a','a1000000-0000-0000-0000-00000000000a','a2000000-0000-0000-0000-00000000000a',20,'2026-12-02');
  IF NOT r.success THEN RAISE EXCEPTION 'FALHA 3b: %', r.error_message; END IF;
  SELECT * INTO r FROM atomic_create_fixed_transaction('aaaaaaaa-0000-0000-0000-00000000000a','Aluguel',1000,'2026-12-05','expense','ca000000-0000-0000-0000-00000000000a','a1000000-0000-0000-0000-00000000000a');
  IF NOT r.success THEN RAISE EXCEPTION 'FALHA 3c: %', r.error_message; END IF;
  RAISE NOTICE 'OK 3 (transação, transferência e série fixa criadas)';
END $$;
DO $$
DECLARE r record;
BEGIN
  -- Transferência: o vínculo linked/to_account entre contas do MESMO usuário segue válido
  SELECT * INTO r FROM atomic_create_transfer('bbbbbbbb-0000-0000-0000-00000000000b','b1000000-0000-0000-0000-00000000000b','a1000000-0000-0000-0000-00000000000a',1,'2026-12-02');
  IF r.success THEN RAISE EXCEPTION 'FALHA 3d: transferência para conta de outro aceita'; END IF;
  RAISE NOTICE 'OK 3d (transferência para conta de outro usuário recusada: %)', r.error_message;
END $$;
RESET ROLE;

\echo '--- 4) Comportamento de exclusão preservado'
DO $$
DECLARE v_cat uuid; v_cnt int;
BEGIN
  -- apagar categoria: transações ficam sem categoria (SET NULL), user_id intacto
  DELETE FROM categories WHERE id='ca000000-0000-0000-0000-00000000000a';
  SELECT count(*) INTO v_cnt FROM transactions WHERE user_id='aaaaaaaa-0000-0000-0000-00000000000a' AND category_id IS NOT NULL;
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'FALHA 4a: % transações ainda com categoria', v_cnt; END IF;
  SELECT count(*) INTO v_cnt FROM transactions WHERE user_id IS NULL;
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'FALHA 4b: user_id anulado'; END IF;

  -- apagar conta destino: transferências ficam sem to_account (SET NULL)
  DELETE FROM accounts WHERE id='a2000000-0000-0000-0000-00000000000a';
  SELECT count(*) INTO v_cnt FROM transactions WHERE to_account_id='a2000000-0000-0000-0000-00000000000a';
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'FALHA 4c'; END IF;

  -- apagar conta: transações dela apagadas (CASCADE)
  DELETE FROM accounts WHERE id='a1000000-0000-0000-0000-00000000000a';
  SELECT count(*) INTO v_cnt FROM transactions WHERE account_id='a1000000-0000-0000-0000-00000000000a';
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'FALHA 4d: % transações órfãs', v_cnt; END IF;
  RAISE NOTICE 'OK 4 (categoria -> SET NULL, conta destino -> SET NULL, conta -> CASCADE)';
END $$;

\echo '--- 5) Todas as FKs novas estão validadas'
DO $$
DECLARE v int;
BEGIN
  SELECT count(*) INTO v FROM pg_constraint WHERE conname LIKE '%\_same\_user\_fkey' AND convalidated;
  IF v <> 8 THEN RAISE EXCEPTION 'FALHA 5: % de 8 validadas', v; END IF;
  RAISE NOTICE 'OK 5 (8 FKs compostas validadas)';
END $$;

\echo '=== TODOS OS TESTES PASSARAM ==='
