-- =============================================================================
-- Testes da migração 20261222000000_idempotent_creates.sql
--
-- Rodar num banco DESCARTÁVEL (ver security_hardening_test.sql para o setup):
--   psql -f supabase/tests/auth_stubs.sql
--   psql -f supabase/migrations/20260213182037_remote_schema.sql
--   psql -f supabase/migrations/20261221200000_security_hardening.sql
--   psql -f supabase/migrations/20261222000000_idempotent_creates.sql
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/idempotent_creates_test.sql
--
-- Cada teste lança EXCEPTION se falhar. Sucesso = todas as linhas "OK".
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001','a@x'),
  ('bbbbbbbb-0000-0000-0000-000000000002','b@x')
ON CONFLICT DO NOTHING;
INSERT INTO accounts(id,user_id,name,type,balance) VALUES
  ('a1a1a1a1-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','Corrente A','checking',100),
  ('a2a2a2a2-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','Poupança A','savings',0);

-- Age como usuário A
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-000000000001","role":"authenticated"}',false);

\echo '--- 1) Transação: reenvio com a mesma chave não duplica nem altera saldo de novo'
DO $$
DECLARE r1 record; r2 record; v_bal numeric; v_cnt int;
BEGIN
  SELECT * INTO r1 FROM atomic_create_transaction_idem('11111111-1111-1111-1111-111111111111',
    'aaaaaaaa-0000-0000-0000-000000000001','Café',10.55,'2026-12-01','expense',NULL,
    'a1a1a1a1-0000-0000-0000-000000000001','completed');
  SELECT * INTO r2 FROM atomic_create_transaction_idem('11111111-1111-1111-1111-111111111111',
    'aaaaaaaa-0000-0000-0000-000000000001','Café',10.55,'2026-12-01','expense',NULL,
    'a1a1a1a1-0000-0000-0000-000000000001','completed');
  SELECT balance INTO v_bal FROM accounts WHERE id='a1a1a1a1-0000-0000-0000-000000000001';
  SELECT count(*) INTO v_cnt FROM transactions WHERE description='Café';
  IF NOT r1.success OR r1.replayed THEN RAISE EXCEPTION 'FALHA 1a: %', row_to_json(r1); END IF;
  IF NOT r2.success OR NOT r2.replayed OR r2.transaction_id <> r1.transaction_id THEN RAISE EXCEPTION 'FALHA 1b: %', row_to_json(r2); END IF;
  IF v_cnt <> 1 THEN RAISE EXCEPTION 'FALHA 1c: % transações', v_cnt; END IF;
  IF v_bal <> 89.45 THEN RAISE EXCEPTION 'FALHA 1d: saldo %', v_bal; END IF;
  RAISE NOTICE 'OK 1 (1 transação, saldo 89.45, centavos preservados)';
END $$;

\echo '--- 2) Falha lógica libera a chave (nova tentativa válida funciona)'
DO $$
DECLARE r record; v_keys int;
BEGIN
  SELECT * INTO r FROM atomic_create_transaction_idem('22222222-2222-2222-2222-222222222222',
    'aaaaaaaa-0000-0000-0000-000000000001','X',5,'2026-12-01','expense',NULL,
    'deadbeef-0000-0000-0000-000000000000','completed');
  IF r.success THEN RAISE EXCEPTION 'FALHA 2a: deveria falhar (conta inexistente)'; END IF;
  SET LOCAL ROLE postgres;
  SELECT count(*) INTO v_keys FROM idempotency_keys WHERE key='22222222-2222-2222-2222-222222222222';
  IF v_keys <> 0 THEN RAISE EXCEPTION 'FALHA 2b: chave não foi liberada'; END IF;
  RAISE NOTICE 'OK 2a (falhou e liberou a chave)';
END $$;
SET ROLE authenticated;
DO $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM atomic_create_transaction_idem('22222222-2222-2222-2222-222222222222',
    'aaaaaaaa-0000-0000-0000-000000000001','Retry',5,'2026-12-01','expense',NULL,
    'a1a1a1a1-0000-0000-0000-000000000001','pending');
  IF NOT r.success OR r.replayed THEN RAISE EXCEPTION 'FALHA 2c: %', row_to_json(r); END IF;
  RAISE NOTICE 'OK 2b (mesma chave reaproveitada após falha)';
END $$;

\echo '--- 3) Mesma chave em outro tipo de operação = erro'
DO $$
BEGIN
  PERFORM * FROM atomic_create_transfer_idem('11111111-1111-1111-1111-111111111111',
    'aaaaaaaa-0000-0000-0000-000000000001','a1a1a1a1-0000-0000-0000-000000000001',
    'a2a2a2a2-0000-0000-0000-000000000002',1,'2026-12-01');
  RAISE EXCEPTION 'FALHA 3: deveria rejeitar';
EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'OK 3 (rejeitado: %)', SQLERRM;
END $$;

\echo '--- 4) Transferência: reenvio não movimenta saldo de novo'
DO $$
DECLARE r1 record; r2 record; v_from numeric; v_to numeric; v_cnt int;
BEGIN
  SELECT * INTO r1 FROM atomic_create_transfer_idem('44444444-4444-4444-4444-444444444444',
    'aaaaaaaa-0000-0000-0000-000000000001','a1a1a1a1-0000-0000-0000-000000000001',
    'a2a2a2a2-0000-0000-0000-000000000002',20,'2026-12-02');
  SELECT * INTO r2 FROM atomic_create_transfer_idem('44444444-4444-4444-4444-444444444444',
    'aaaaaaaa-0000-0000-0000-000000000001','a1a1a1a1-0000-0000-0000-000000000001',
    'a2a2a2a2-0000-0000-0000-000000000002',20,'2026-12-02');
  SELECT balance INTO v_from FROM accounts WHERE id='a1a1a1a1-0000-0000-0000-000000000001';
  SELECT balance INTO v_to FROM accounts WHERE id='a2a2a2a2-0000-0000-0000-000000000002';
  SELECT count(*) INTO v_cnt FROM transactions WHERE type='transfer';
  IF NOT r1.success OR r1.replayed THEN RAISE EXCEPTION 'FALHA 4a: %', row_to_json(r1); END IF;
  IF NOT r2.replayed OR r2.outgoing_transaction_id <> r1.outgoing_transaction_id THEN RAISE EXCEPTION 'FALHA 4b: %', row_to_json(r2); END IF;
  IF v_cnt <> 2 OR v_from <> 69.45 OR v_to <> 20 THEN RAISE EXCEPTION 'FALHA 4c: cnt=% from=% to=%', v_cnt, v_from, v_to; END IF;
  RAISE NOTICE 'OK 4 (2 lançamentos, saldos 69.45 / 20)';
END $$;

\echo '--- 5) Transação fixa: reenvio não gera nova série'
DO $$
DECLARE r1 record; r2 record; v_cnt_before int; v_cnt_after int;
BEGIN
  SELECT * INTO r1 FROM atomic_create_fixed_transaction_idem('55555555-5555-5555-5555-555555555555',
    'aaaaaaaa-0000-0000-0000-000000000001','Aluguel',1500,'2026-12-05','expense',NULL,
    'a1a1a1a1-0000-0000-0000-000000000001');
  SELECT count(*) INTO v_cnt_before FROM transactions WHERE description='Aluguel';
  SELECT * INTO r2 FROM atomic_create_fixed_transaction_idem('55555555-5555-5555-5555-555555555555',
    'aaaaaaaa-0000-0000-0000-000000000001','Aluguel',1500,'2026-12-05','expense',NULL,
    'a1a1a1a1-0000-0000-0000-000000000001');
  SELECT count(*) INTO v_cnt_after FROM transactions WHERE description='Aluguel';
  IF NOT r1.success OR r1.replayed THEN RAISE EXCEPTION 'FALHA 5a: %', row_to_json(r1); END IF;
  IF NOT r2.replayed OR r2.parent_id <> r1.parent_id OR r2.created_count <> r1.created_count THEN RAISE EXCEPTION 'FALHA 5b: %', row_to_json(r2); END IF;
  IF v_cnt_after <> v_cnt_before THEN RAISE EXCEPTION 'FALHA 5c: % -> %', v_cnt_before, v_cnt_after; END IF;
  RAISE NOTICE 'OK 5 (% lançamentos, sem duplicar)', v_cnt_after;
END $$;

\echo '--- 6) Usuário B não pode reutilizar a chave de A nem agir em nome de A'
SELECT set_config('request.jwt.claims','{"sub":"bbbbbbbb-0000-0000-0000-000000000002","role":"authenticated"}',false);
DO $$
BEGIN
  BEGIN
    PERFORM * FROM atomic_create_transaction_idem('11111111-1111-1111-1111-111111111111',
      'bbbbbbbb-0000-0000-0000-000000000002','B',1,'2026-12-01','expense',NULL,
      'a1a1a1a1-0000-0000-0000-000000000001','completed');
    RAISE EXCEPTION 'FALHA 6a: B reutilizou chave de A';
  EXCEPTION WHEN unique_violation THEN
    RAISE NOTICE 'OK 6a (chave de outro usuário rejeitada)';
  END;
  BEGIN
    PERFORM * FROM atomic_create_transaction_idem('66666666-6666-6666-6666-666666666666',
      'aaaaaaaa-0000-0000-0000-000000000001','B se passando por A',1,'2026-12-01','expense',NULL,
      'a1a1a1a1-0000-0000-0000-000000000001','completed');
    RAISE EXCEPTION 'FALHA 6b: B agiu como A';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'OK 6b (Unauthorized)';
  END;
END $$;

\echo '--- 7) Tabela de chaves e helpers inacessíveis ao usuário'
DO $$
BEGIN
  BEGIN
    PERFORM 1 FROM idempotency_keys;
    RAISE EXCEPTION 'FALHA 7a: authenticated leu idempotency_keys';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'OK 7a (tabela protegida)';
  END;
  BEGIN
    PERFORM idem_finish('11111111-1111-1111-1111-111111111111', false, NULL);
    RAISE EXCEPTION 'FALHA 7b: authenticated chamou idem_finish';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'OK 7b (helper protegido)';
  END;
END $$;
RESET ROLE;

\echo '--- 8) anon não executa'
SET ROLE anon;
SELECT set_config('request.jwt.claims','{"role":"anon"}',false);
DO $$
BEGIN
  PERFORM * FROM atomic_create_transaction_idem('88888888-8888-8888-8888-888888888888',
    'aaaaaaaa-0000-0000-0000-000000000001','anon',1,'2026-12-01','expense',NULL,
    'a1a1a1a1-0000-0000-0000-000000000001','completed');
  RAISE EXCEPTION 'FALHA 8: anon executou';
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'OK 8 (permission denied)';
END $$;
RESET ROLE;

\echo '=== TODOS OS TESTES PASSARAM ==='
