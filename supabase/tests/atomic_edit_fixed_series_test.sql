-- =============================================================================
-- Testes da migração 20261222010000_atomic_edit_fixed_series.sql
-- Banco DESCARTÁVEL: auth_stubs + schema + security_hardening + esta migração.
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/atomic_edit_fixed_series_test.sql
-- Cada teste lança EXCEPTION se falhar.
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES
  ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x'),
  ('bbbbbbbb-0000-0000-0000-0000000000b2','b@x')
ON CONFLICT DO NOTHING;
INSERT INTO accounts(id,user_id,name,type,balance) VALUES
  ('a1a1a1a1-0000-0000-0000-0000000000a1','aaaaaaaa-0000-0000-0000-0000000000a1','Corrente A','checking',1000);

SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-0000000000a1","role":"authenticated"}',false);

-- Série mensal começando em 31/01/2027 (para testar fevereiro)
CREATE TEMP TABLE serie AS
SELECT parent_id FROM atomic_create_fixed_transaction(
  'aaaaaaaa-0000-0000-0000-0000000000a1','Aluguel',1500,'2027-01-31','expense',NULL,
  'a1a1a1a1-0000-0000-0000-0000000000a1');

-- Uma filha já concluída (março) deve ser preservada
UPDATE transactions SET status='completed'
WHERE parent_transaction_id=(SELECT parent_id FROM serie) AND date_trunc('month',date)='2027-03-01';

\echo '--- 1) Edição de valor + dia: pendentes atualizadas, concluída preservada, fevereiro ajustado'
DO $$
DECLARE r record; v_parent uuid := (SELECT parent_id FROM serie); v_bad int; v_feb date; v_mar record; v_par record;
BEGIN
  SELECT * INTO r FROM atomic_edit_fixed_series('aaaaaaaa-0000-0000-0000-0000000000a1', v_parent,
    '{"amount": 1800, "date": "2027-01-30", "description": "Aluguel novo"}');
  IF NOT r.success THEN RAISE EXCEPTION 'FALHA 1a: %', r.error_message; END IF;

  SELECT count(*) INTO v_bad FROM transactions
   WHERE (id=v_parent OR parent_transaction_id=v_parent) AND status='pending'
     AND (amount <> -1800 OR description <> 'Aluguel novo');
  IF v_bad > 0 THEN RAISE EXCEPTION 'FALHA 1b: % pendentes sem o valor/descrição novos', v_bad; END IF;

  SELECT count(*) INTO v_bad FROM transactions
   WHERE parent_transaction_id=v_parent AND status='pending'
     AND extract(day FROM date) <> least(30, extract(day FROM date_trunc('month',date)+interval '1 month - 1 day'));
  IF v_bad > 0 THEN RAISE EXCEPTION 'FALHA 1c: % filhas com dia errado', v_bad; END IF;

  SELECT date INTO v_feb FROM transactions WHERE parent_transaction_id=v_parent AND date_trunc('month',date)='2027-02-01';
  IF v_feb <> '2027-02-28' THEN RAISE EXCEPTION 'FALHA 1d: fevereiro = %', v_feb; END IF;

  SELECT amount, description, date INTO v_mar FROM transactions
   WHERE parent_transaction_id=v_parent AND date_trunc('month',date)='2027-03-01';
  IF v_mar.amount <> -1500 OR v_mar.description <> 'Aluguel' OR v_mar.date <> '2027-03-31' THEN
    RAISE EXCEPTION 'FALHA 1e: concluída alterada: %', row_to_json(v_mar);
  END IF;

  SELECT date INTO v_par FROM transactions WHERE id=v_parent;
  RAISE NOTICE 'OK 1 (% lançamentos editados, fev=%, março concluído intacto, principal=%)', r.updated_count, v_feb, v_par.date;
END $$;

\echo '--- 2) Falha no meio (período fechado em junho): NADA é alterado'
RESET ROLE;
INSERT INTO period_closures(user_id, period_start, period_end, closure_type, closed_by)
VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','2027-06-01','2027-06-30','monthly','aaaaaaaa-0000-0000-0000-0000000000a1');
SET ROLE authenticated;
DO $$
DECLARE r record; v_parent uuid := (SELECT parent_id FROM serie); v_changed int;
BEGIN
  SELECT * INTO r FROM atomic_edit_fixed_series('aaaaaaaa-0000-0000-0000-0000000000a1', v_parent, '{"amount": 9999}');
  IF r.success THEN RAISE EXCEPTION 'FALHA 2a: deveria falhar'; END IF;
  SELECT count(*) INTO v_changed FROM transactions WHERE (id=v_parent OR parent_transaction_id=v_parent) AND amount = -9999;
  IF v_changed > 0 THEN RAISE EXCEPTION 'FALHA 2b: % lançamentos ficaram com o valor novo (série pela metade)', v_changed; END IF;
  RAISE NOTICE 'OK 2 (falhou: "%", nenhum mês alterado)', r.error_message;
END $$;
RESET ROLE;
DELETE FROM period_closures;
SET ROLE authenticated;

\echo '--- 3) status não é aplicado à série; id de filha é rejeitado'
DO $$
DECLARE r record; v_parent uuid := (SELECT parent_id FROM serie); v_child uuid; v_done int;
BEGIN
  SELECT * INTO r FROM atomic_edit_fixed_series('aaaaaaaa-0000-0000-0000-0000000000a1', v_parent, '{"status": "completed"}');
  IF r.success THEN RAISE EXCEPTION 'FALHA 3a: status sozinho deveria ser recusado'; END IF;
  SELECT count(*) INTO v_done FROM transactions WHERE parent_transaction_id=v_parent AND status='completed';
  IF v_done <> 1 THEN RAISE EXCEPTION 'FALHA 3b: % concluídas', v_done; END IF;

  SELECT id INTO v_child FROM transactions WHERE parent_transaction_id=v_parent LIMIT 1;
  SELECT * INTO r FROM atomic_edit_fixed_series('aaaaaaaa-0000-0000-0000-0000000000a1', v_child, '{"amount": 1}');
  IF r.success THEN RAISE EXCEPTION 'FALHA 3c: aceitou filha como principal'; END IF;
  RAISE NOTICE 'OK 3 (status ignorado, filha rejeitada: %)', r.error_message;
END $$;

\echo '--- 4) Outro usuário não edita a série de A'
SELECT set_config('request.jwt.claims','{"sub":"bbbbbbbb-0000-0000-0000-0000000000b2","role":"authenticated"}',false);
DO $$
DECLARE r record; v_parent uuid := (SELECT parent_id FROM serie); v_changed int;
BEGIN
  SELECT * INTO r FROM atomic_edit_fixed_series('bbbbbbbb-0000-0000-0000-0000000000b2', v_parent, '{"amount": 1}');
  IF r.success THEN RAISE EXCEPTION 'FALHA 4a: B editou a série de A'; END IF;
  SELECT * INTO r FROM atomic_edit_fixed_series('aaaaaaaa-0000-0000-0000-0000000000a1', v_parent, '{"amount": 1}');
  IF r.success THEN RAISE EXCEPTION 'FALHA 4b: B se passou por A'; END IF;
  SELECT count(*) INTO v_changed FROM transactions WHERE (id=v_parent OR parent_transaction_id=v_parent) AND amount = -1;
  IF v_changed > 0 THEN RAISE EXCEPTION 'FALHA 4c: série alterada'; END IF;
  RAISE NOTICE 'OK 4 (recusado: %)', r.error_message;
END $$;
RESET ROLE;

\echo '--- 5) anon não executa'
SET ROLE anon;
SELECT set_config('request.jwt.claims','{"role":"anon"}',false);
DO $$
BEGIN
  PERFORM * FROM atomic_edit_fixed_series('aaaaaaaa-0000-0000-0000-0000000000a1', gen_random_uuid(), '{"amount": 1}');
  RAISE EXCEPTION 'FALHA 5: anon executou';
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'OK 5 (permission denied)';
END $$;
RESET ROLE;

\echo '=== TODOS OS TESTES PASSARAM ==='
