-- =============================================================================
-- Testes da migração 20261223070000_invoice_month_maintenance.sql (banco DESCARTÁVEL)
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x') ON CONFLICT DO NOTHING;
-- cartão A: fecha 5, vence 12 | cartão B: fecha 25, vence 5 (vence no mês seguinte ao fechamento)
INSERT INTO accounts(id,user_id,name,type,balance,closing_date,due_date) VALUES
  ('aaaaaaaa-2222-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-0000000000a1','Cartão A','credit',0,5,12),
  ('aaaaaaaa-2222-0000-0000-00000000000b','aaaaaaaa-0000-0000-0000-0000000000a1','Cartão B','credit',0,25,5),
  ('aaaaaaaa-2222-0000-0000-00000000000c','aaaaaaaa-0000-0000-0000-0000000000a1','Corrente','checking',0,NULL,NULL);

DO $$ BEGIN
  IF calc_invoice_month('2027-01-03',5,12) <> '2027-01' THEN RAISE EXCEPTION 'FALHA 1a'; END IF;
  IF calc_invoice_month('2027-01-05',5,12) <> '2027-01' THEN RAISE EXCEPTION 'FALHA 1b (dia do fechamento fica no ciclo)'; END IF;
  IF calc_invoice_month('2027-01-06',5,12) <> '2027-02' THEN RAISE EXCEPTION 'FALHA 1c'; END IF;
  IF calc_invoice_month('2027-01-20',25,5) <> '2027-02' THEN RAISE EXCEPTION 'FALHA 1d'; END IF;
  IF calc_invoice_month('2027-01-28',25,5) <> '2027-03' THEN RAISE EXCEPTION 'FALHA 1e'; END IF;
  IF calc_invoice_month('2027-12-28',25,5) <> '2028-02' THEN RAISE EXCEPTION 'FALHA 1f (virada de ano)'; END IF;
  IF calc_invoice_month('2027-03-10',NULL,NULL) <> '2027-03' THEN RAISE EXCEPTION 'FALHA 1g'; END IF;
  RAISE NOTICE 'OK 1 (cálculo igual ao do app)';
END $$;

INSERT INTO transactions(id,user_id,description,amount,date,type,account_id,status,invoice_month,invoice_month_overridden) VALUES
  ('aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','sem mês',-10,'2027-01-10','expense','aaaaaaaa-2222-0000-0000-00000000000a','completed',NULL,false),
  ('aaaaaaaa-3333-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000a1','mês do app',-10,'2027-01-03','expense','aaaaaaaa-2222-0000-0000-00000000000a','completed','2027-01',false),
  ('aaaaaaaa-3333-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-0000000000a1','manual',-10,'2027-01-03','expense','aaaaaaaa-2222-0000-0000-00000000000a','completed','2027-05',true),
  ('aaaaaaaa-3333-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-0000000000a1','pagamento',10,'2027-01-20','income','aaaaaaaa-2222-0000-0000-00000000000a','completed','2027-01',true),
  ('aaaaaaaa-3333-0000-0000-000000000005','aaaaaaaa-0000-0000-0000-0000000000a1','corrente',-10,'2027-01-20','expense','aaaaaaaa-2222-0000-0000-00000000000c','completed',NULL,false);

CREATE TEMP VIEW m AS SELECT description d, invoice_month im FROM transactions WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1';

DO $$ BEGIN
  IF (SELECT im FROM m WHERE d='sem mês') IS DISTINCT FROM '2027-02' THEN RAISE EXCEPTION 'FALHA 2a: insert sem mês'; END IF;
  IF (SELECT im FROM m WHERE d='mês do app') <> '2027-01' THEN RAISE EXCEPTION 'FALHA 2b'; END IF;
  IF (SELECT im FROM m WHERE d='corrente') IS NOT NULL THEN RAISE EXCEPTION 'FALHA 2c: conta corrente ganhou mês'; END IF;
  RAISE NOTICE 'OK 2 (insert)';
END $$;

-- mudar só descrição mantém; mudar data recalcula; manual e pagamento não mudam
UPDATE transactions SET description='mês do app' WHERE id='aaaaaaaa-3333-0000-0000-000000000002';
UPDATE transactions SET date='2027-01-20' WHERE id IN ('aaaaaaaa-3333-0000-0000-000000000002','aaaaaaaa-3333-0000-0000-000000000003','aaaaaaaa-3333-0000-0000-000000000004');
DO $$ BEGIN
  IF (SELECT im FROM m WHERE d='mês do app') <> '2027-02' THEN RAISE EXCEPTION 'FALHA 3a: data mudou e mês não'; END IF;
  IF (SELECT im FROM m WHERE d='manual') <> '2027-05' THEN RAISE EXCEPTION 'FALHA 3b: mexeu no manual'; END IF;
  IF (SELECT im FROM m WHERE d='pagamento') <> '2027-01' THEN RAISE EXCEPTION 'FALHA 3c: mexeu no pagamento'; END IF;
  RAISE NOTICE 'OK 3 (update de data)';
END $$;

-- trocar de cartão recalcula com o fechamento do novo; ir para corrente zera
UPDATE transactions SET account_id='aaaaaaaa-2222-0000-0000-00000000000b' WHERE id='aaaaaaaa-3333-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT im FROM m WHERE d='mês do app') <> '2027-02' THEN RAISE EXCEPTION 'FALHA 4a'; END IF;
END $$;
UPDATE transactions SET account_id='aaaaaaaa-2222-0000-0000-00000000000c' WHERE id='aaaaaaaa-3333-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT im FROM m WHERE d='sem mês') IS NOT NULL THEN RAISE EXCEPTION 'FALHA 4b'; END IF;
  RAISE NOTICE 'OK 4 (troca de conta)';
END $$;

-- o objetivo: mudar o fechamento do cartão NÃO move o histórico gravado
UPDATE accounts SET closing_date=1 WHERE id='aaaaaaaa-2222-0000-0000-00000000000b';
DO $$ BEGIN
  IF (SELECT im FROM m WHERE d='mês do app') <> '2027-02' THEN RAISE EXCEPTION 'FALHA 5: histórico mudou'; END IF;
  RAISE NOTICE 'OK 5 (mudar fechamento não altera mês gravado)';
END $$;

-- desmarcar manual recalcula
UPDATE transactions SET invoice_month_overridden=false, invoice_month=NULL WHERE id='aaaaaaaa-3333-0000-0000-000000000003';
DO $$ BEGIN
  IF (SELECT im FROM m WHERE d='manual') <> '2027-02' THEN RAISE EXCEPTION 'FALHA 6'; END IF;
  RAISE NOTICE 'OK 6 (manual desfeito volta ao cálculo)';
END $$;

\echo '=== TODOS OS TESTES PASSARAM ==='
