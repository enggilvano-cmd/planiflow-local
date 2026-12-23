-- =============================================================================
-- Testes da migração 20261223020000_atomic_pay_bill.sql (banco DESCARTÁVEL)
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES
  ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x'),
  ('bbbbbbbb-0000-0000-0000-0000000000b2','b@x') ON CONFLICT DO NOTHING;
INSERT INTO accounts(id,user_id,name,type,balance,limit_amount,closing_date,due_date) VALUES
  ('a1000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Corrente','checking',0,NULL,NULL,NULL),
  ('a2000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000a1','Cartão','credit',0,500000,25,5),
  ('b1000000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-0000000000b2','Conta B','checking',0,NULL,NULL,NULL);
INSERT INTO chart_of_accounts(user_id, code, name, category, nature)
SELECT 'aaaaaaaa-0000-0000-0000-0000000000a1', c, n, k::account_category, 'debit'::account_nature
FROM (VALUES ('1.01.02','Bancos','asset'),('2.01.01','Cartões','liability')) v(c,n,k)
ON CONFLICT DO NOTHING;

-- Estado inicial: 1000 na corrente, 300 de dívida no cartão
INSERT INTO transactions(user_id,description,amount,date,type,status,account_id) VALUES
  ('aaaaaaaa-0000-0000-0000-0000000000a1','Salário',1000,'2026-12-01','income','completed','a1000000-0000-0000-0000-000000000001'),
  ('aaaaaaaa-0000-0000-0000-0000000000a1','Compra',-300,'2026-12-02','expense','completed','a2000000-0000-0000-0000-000000000002');
SELECT recalculate_account_balance('a1000000-0000-0000-0000-000000000001');
SELECT recalculate_account_balance('a2000000-0000-0000-0000-000000000002');

SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-0000000000a1","role":"authenticated"}',false);

\echo '--- 1) pagamento completo'
CREATE TEMP TABLE r AS SELECT atomic_pay_bill(
  'aaaaaaaa-0000-0000-0000-0000000000a1','a2000000-0000-0000-0000-000000000002','a1000000-0000-0000-0000-000000000001',
  300, '2026-12-20', NULL, '2027-01',
  'd0000000-0000-0000-0000-00000000000d','c0000000-0000-0000-0000-00000000000c') AS j;
DO $$ DECLARE j jsonb := (SELECT j FROM r); BEGIN
  IF (SELECT balance FROM accounts WHERE id='a1000000-0000-0000-0000-000000000001') <> 700 THEN RAISE EXCEPTION 'FALHA 1a: saldo corrente'; END IF;
  IF (SELECT balance FROM accounts WHERE id='a2000000-0000-0000-0000-000000000002') <> 0 THEN RAISE EXCEPTION 'FALHA 1b: saldo cartão'; END IF;
  IF (j->'debit_balance'->>'new_balance')::numeric <> 700 OR (j->'credit_balance'->>'new_balance')::numeric <> 0 THEN RAISE EXCEPTION 'FALHA 1c: retorno %', j; END IF;
  IF (SELECT linked_transaction_id FROM transactions WHERE id='d0000000-0000-0000-0000-00000000000d') <> 'c0000000-0000-0000-0000-00000000000c'
     OR (SELECT linked_transaction_id FROM transactions WHERE id='c0000000-0000-0000-0000-00000000000c') <> 'd0000000-0000-0000-0000-00000000000d' THEN
    RAISE EXCEPTION 'FALHA 1d: vínculo';
  END IF;
  IF NOT (SELECT invoice_month = '2027-01' AND invoice_month_overridden FROM transactions WHERE id='c0000000-0000-0000-0000-00000000000c') THEN RAISE EXCEPTION 'FALHA 1e: mês da fatura'; END IF;
  IF (SELECT count(*) FROM journal_entries WHERE transaction_id IN ('d0000000-0000-0000-0000-00000000000d','c0000000-0000-0000-0000-00000000000c')) <> 2 THEN RAISE EXCEPTION 'FALHA 1f: contabilidade'; END IF;
  IF (j->>'replayed')::boolean THEN RAISE EXCEPTION 'FALHA 1g'; END IF;
  RAISE NOTICE 'OK 1 (saldos 700/0, vínculo, mês da fatura, 2 lançamentos contábeis)';
END $$;

\echo '--- 2) reenvio com a mesma chave não duplica'
CREATE TEMP TABLE r2 AS SELECT atomic_pay_bill(
  'aaaaaaaa-0000-0000-0000-0000000000a1','a2000000-0000-0000-0000-000000000002','a1000000-0000-0000-0000-000000000001',
  300, '2026-12-20', NULL, '2027-01',
  'd0000000-0000-0000-0000-00000000000d','c0000000-0000-0000-0000-00000000000c') AS j;
DO $$ BEGIN
  IF NOT ((SELECT j FROM r2)->>'replayed')::boolean THEN RAISE EXCEPTION 'FALHA 2a: replayed'; END IF;
  IF (SELECT count(*) FROM transactions WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1') <> 4 THEN RAISE EXCEPTION 'FALHA 2b: duplicou'; END IF;
  IF (SELECT balance FROM accounts WHERE id='a1000000-0000-0000-0000-000000000001') <> 700 THEN RAISE EXCEPTION 'FALHA 2c: saldo mudou'; END IF;
  IF (SELECT count(*) FROM journal_entries WHERE transaction_id='c0000000-0000-0000-0000-00000000000c') <> 1 THEN RAISE EXCEPTION 'FALHA 2d: contabilidade duplicada'; END IF;
  RAISE NOTICE 'OK 2 (reenvio idempotente)';
END $$;

\echo '--- 3) falha no meio desfaz TUDO (antes: saída gravada sem a entrada)'
DO $$ BEGIN
  -- entrada com ID de outro lançamento (a Compra): a saída já foi inserida quando o erro ocorre
  BEGIN
    PERFORM atomic_pay_bill(
      'aaaaaaaa-0000-0000-0000-0000000000a1','a2000000-0000-0000-0000-000000000002','a1000000-0000-0000-0000-000000000001',
      50, '2026-12-21', NULL, NULL,
      'd9000000-0000-0000-0000-00000000000d', (SELECT id FROM transactions WHERE description='Compra'));
    RAISE EXCEPTION 'FALHA 3a: chave de outro lançamento aceita';
  EXCEPTION WHEN SQLSTATE '23505' THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM transactions WHERE id='d9000000-0000-0000-0000-00000000000d') THEN RAISE EXCEPTION 'FALHA 3b: gravou parcial'; END IF;
  BEGIN
    PERFORM atomic_pay_bill(
      'aaaaaaaa-0000-0000-0000-0000000000a1','a2000000-0000-0000-0000-000000000002','a1000000-0000-0000-0000-000000000001',
      50, '2026-12-21', NULL, '2027-13', 'd8000000-0000-0000-0000-00000000000d', NULL);
    RAISE EXCEPTION 'FALHA 3c: mês inválido aceito';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  IF (SELECT balance FROM accounts WHERE id='a1000000-0000-0000-0000-000000000001') <> 700 THEN RAISE EXCEPTION 'FALHA 3d: saldo mudou'; END IF;
  RAISE NOTICE 'OK 3 (erro não deixa nada gravado; chave de outro lançamento recusada)';
END $$;

\echo '--- 4) validações e isolamento'
DO $$ BEGIN
  PERFORM atomic_pay_bill('aaaaaaaa-0000-0000-0000-0000000000a1','a2000000-0000-0000-0000-000000000002','b1000000-0000-0000-0000-000000000001',10,'2026-12-21');
  RAISE EXCEPTION 'FALHA 4a: usou conta de outro usuário';
EXCEPTION WHEN SQLSTATE '22023' THEN RAISE NOTICE 'OK 4a (conta de outro usuário recusada)';
END $$;
DO $$ BEGIN
  PERFORM atomic_pay_bill('bbbbbbbb-0000-0000-0000-0000000000b2','a2000000-0000-0000-0000-000000000002','a1000000-0000-0000-0000-000000000001',10,'2026-12-21');
  RAISE EXCEPTION 'FALHA 4b: agiu em nome de outro';
EXCEPTION WHEN SQLSTATE '42501' THEN RAISE NOTICE 'OK 4b (p_user_id de outro recusado)';
END $$;
DO $$ BEGIN
  PERFORM atomic_pay_bill('aaaaaaaa-0000-0000-0000-0000000000a1','a1000000-0000-0000-0000-000000000001','a2000000-0000-0000-0000-000000000002',10,'2026-12-21');
  RAISE EXCEPTION 'FALHA 4c: pagou conta corrente como fatura';
EXCEPTION WHEN SQLSTATE '22023' THEN RAISE NOTICE 'OK 4c (conta paga precisa ser cartão)';
END $$;
DO $$ BEGIN
  PERFORM atomic_pay_bill('aaaaaaaa-0000-0000-0000-0000000000a1','a2000000-0000-0000-0000-000000000002','a1000000-0000-0000-0000-000000000001',0,'2026-12-21');
  RAISE EXCEPTION 'FALHA 4d: valor zero';
EXCEPTION WHEN SQLSTATE '22023' THEN RAISE NOTICE 'OK 4d (valor zero recusado)';
END $$;
RESET ROLE;

\echo '--- 5) período fechado'
INSERT INTO period_closures(user_id, period_start, period_end, is_locked, closure_type, closed_by)
VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','2026-11-01','2026-11-30',true,'monthly','aaaaaaaa-0000-0000-0000-0000000000a1');
SET ROLE authenticated;
DO $$ BEGIN
  PERFORM atomic_pay_bill('aaaaaaaa-0000-0000-0000-0000000000a1','a2000000-0000-0000-0000-000000000002','a1000000-0000-0000-0000-000000000001',10,'2026-11-15');
  RAISE EXCEPTION 'FALHA 5: período fechado aceito';
EXCEPTION WHEN SQLSTATE '42501' THEN RAISE NOTICE 'OK 5 (período fechado recusado)';
END $$;
RESET ROLE;

DO $$ BEGIN
  IF has_function_privilege('anon','public.atomic_pay_bill(uuid,uuid,uuid,numeric,date,text,text,uuid,uuid)','execute') THEN
    RAISE EXCEPTION 'FALHA 6: anon executa';
  END IF;
  RAISE NOTICE 'OK 6 (anon sem acesso)';
END $$;

\echo '=== TODOS OS TESTES PASSARAM ==='
