-- =============================================================================
-- Testes da migração 20261223080000_bill_payment_as_transfer.sql (banco DESCARTÁVEL)
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x') ON CONFLICT DO NOTHING;
DELETE FROM user_roles WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1';
DELETE FROM profiles WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1';
INSERT INTO profiles(user_id,email,full_name,is_active) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x','A',true);
INSERT INTO user_roles(user_id,role) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','admin');
INSERT INTO accounts(id,user_id,name,type,balance,closing_date,due_date,limit_amount) VALUES
  ('aaaaaaaa-2222-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Corrente','checking',0,NULL,NULL,0),
  ('aaaaaaaa-2222-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000a1','Cartão','credit',0,5,12,100000);
-- compra no cartão 300, salário 1000, pagamento da fatura 300 (par vinculado)
INSERT INTO transactions(id,user_id,description,amount,date,type,account_id,status) VALUES
  ('aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Compra',-300,'2027-01-03','expense','aaaaaaaa-2222-0000-0000-000000000002','completed'),
  ('aaaaaaaa-3333-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000a1','Salário',1000,'2027-01-05','income','aaaaaaaa-2222-0000-0000-000000000001','completed'),
  ('aaaaaaaa-3333-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-0000000000a1','Pagamento fatura',-300,'2027-01-12','expense','aaaaaaaa-2222-0000-0000-000000000001','completed'),
  ('aaaaaaaa-3333-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-0000000000a1','Pagamento recebido',300,'2027-01-12','income','aaaaaaaa-2222-0000-0000-000000000002','completed');
UPDATE transactions SET linked_transaction_id='aaaaaaaa-3333-0000-0000-000000000004' WHERE id='aaaaaaaa-3333-0000-0000-000000000003';
UPDATE transactions SET linked_transaction_id='aaaaaaaa-3333-0000-0000-000000000003' WHERE id='aaaaaaaa-3333-0000-0000-000000000004';

SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-0000000000a1","role":"authenticated"}',false);

DO $$ DECLARE d record; t record; BEGIN
  SELECT * INTO d FROM get_dashboard_metrics('aaaaaaaa-0000-0000-0000-0000000000a1','2027-01-01','2027-01-31');
  IF d.period_income <> 1000 OR d.period_expenses <> 300 THEN
    RAISE EXCEPTION 'FALHA 1: dashboard receitas % despesas % (esperado 1000 / 300)', d.period_income, d.period_expenses;
  END IF;
  RAISE NOTICE 'OK 1 (dashboard: pagamento de fatura fora, compra conta uma vez)';

  SELECT * INTO t FROM get_transactions_totals('aaaaaaaa-0000-0000-0000-0000000000a1','all','all','all','all','all',NULL,NULL,'2027-01-01','2027-01-31',NULL,'all',false);
  IF t.total_income <> 1000 OR t.total_expenses <> 300 THEN
    RAISE EXCEPTION 'FALHA 2: totais % / %', t.total_income, t.total_expenses;
  END IF;
  SELECT * INTO t FROM get_transactions_totals('aaaaaaaa-0000-0000-0000-0000000000a1','expense','all','all','all','all',NULL,NULL,'2027-01-01','2027-01-31',NULL,'all',false);
  IF t.total_expenses <> 300 THEN RAISE EXCEPTION 'FALHA 3: filtro despesas %', t.total_expenses; END IF;
  SELECT * INTO t FROM get_transactions_totals('aaaaaaaa-0000-0000-0000-0000000000a1','transfer','all','all','all','all',NULL,NULL,'2027-01-01','2027-01-31',NULL,'all',true);
  IF t.total_income <> 300 OR t.total_expenses <> 300 THEN
    RAISE EXCEPTION 'FALHA 4: filtro transferências % / % (esperado o pagamento)', t.total_income, t.total_expenses;
  END IF;
  RAISE NOTICE 'OK 2-4 (totais da tela de Transações e filtro Transferências)';
END $$;
RESET ROLE;

\echo '=== TODOS OS TESTES PASSARAM ==='
