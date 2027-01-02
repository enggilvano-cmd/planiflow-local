-- =============================================================================
-- Testes da migração 20270101230000_overspent_provision_totals.sql (banco DESCARTÁVEL)
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x') ON CONFLICT DO NOTHING;
DELETE FROM user_roles WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1';
DELETE FROM profiles WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1';
INSERT INTO profiles(user_id,email,full_name,is_active) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x','A',true);
INSERT INTO user_roles(user_id,role) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','admin');
INSERT INTO accounts(id,user_id,name,type,balance) VALUES
  ('aaaaaaaa-2222-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Corrente','checking',0);
INSERT INTO categories(id,user_id,name,type,color) VALUES
  ('aaaaaaaa-4444-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Alimentação','expense','#f00'),
  ('aaaaaaaa-4444-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000a1','Renda Extra','income','#0f0');
-- Planejamento: principais + previstos de janeiro (1.000 de despesa, 1.800 de receita)
INSERT INTO transactions(id,user_id,description,amount,date,type,account_id,category_id,status,is_fixed,is_provision,parent_transaction_id) VALUES
  ('aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Prev. Alimentação',-1000,'2026-12-27','expense','aaaaaaaa-2222-0000-0000-000000000001','aaaaaaaa-4444-0000-0000-000000000001','pending',true,true,NULL),
  ('aaaaaaaa-3333-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000a1','Aluguel',1800,'2026-12-01','income','aaaaaaaa-2222-0000-0000-000000000001','aaaaaaaa-4444-0000-0000-000000000002','pending',true,true,NULL);
INSERT INTO transactions(id,user_id,description,amount,date,type,account_id,category_id,status,is_fixed,is_provision,parent_transaction_id) VALUES
  ('aaaaaaaa-3333-0000-0000-000000000011','aaaaaaaa-0000-0000-0000-0000000000a1','Prev. Alimentação',-1000,'2027-01-27','expense','aaaaaaaa-2222-0000-0000-000000000001','aaaaaaaa-4444-0000-0000-000000000001','pending',true,true,'aaaaaaaa-3333-0000-0000-000000000001'),
  ('aaaaaaaa-3333-0000-0000-000000000012','aaaaaaaa-0000-0000-0000-0000000000a1','Aluguel',1800,'2027-01-31','income','aaaaaaaa-2222-0000-0000-000000000001','aaaaaaaa-4444-0000-0000-000000000002','pending',true,true,'aaaaaaaa-3333-0000-0000-000000000002');

CREATE FUNCTION pg_temp.confere(rotulo text, rec numeric, des numeric) RETURNS void LANGUAGE plpgsql AS $$
DECLARE d record; t record; BEGIN
  PERFORM set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-0000000000a1","role":"authenticated"}',false);
  SELECT * INTO d FROM get_dashboard_metrics('aaaaaaaa-0000-0000-0000-0000000000a1','2027-01-01','2027-01-31');
  SELECT * INTO t FROM get_transactions_totals('aaaaaaaa-0000-0000-0000-0000000000a1','all','all','all','all','all',NULL,NULL,'2027-01-01','2027-01-31',NULL,'all',false);
  IF (d.period_income,d.period_expenses,d.balance) IS DISTINCT FROM (rec,des,rec-des) THEN
    RAISE EXCEPTION 'FALHA % (Início): % / % / %', rotulo, d.period_income, d.period_expenses, d.balance; END IF;
  IF (t.total_income,t.total_expenses,t.balance) IS DISTINCT FROM (rec,des,rec-des) THEN
    RAISE EXCEPTION 'FALHA % (Lançamentos): % / % / %', rotulo, t.total_income, t.total_expenses, t.balance; END IF;
  RAISE NOTICE 'OK %: receitas %, despesas %', rotulo, rec, des;
END $$;

SELECT pg_temp.confere('1 só previstos', 1800, 1000);

-- abaixo do previsto: real + resto = previsto
INSERT INTO transactions(id,user_id,description,amount,date,type,account_id,category_id,status) VALUES
  ('aaaaaaaa-3333-0000-0000-000000000021','aaaaaaaa-0000-0000-0000-0000000000a1','Mercado',-400,'2027-01-05','expense','aaaaaaaa-2222-0000-0000-000000000001','aaaaaaaa-4444-0000-0000-000000000001','completed'),
  ('aaaaaaaa-3333-0000-0000-000000000022','aaaaaaaa-0000-0000-0000-0000000000a1','Aluguel',1324,'2027-01-04','income','aaaaaaaa-2222-0000-0000-000000000001','aaaaaaaa-4444-0000-0000-000000000002','pending');
SELECT pg_temp.confere('2 abaixo do previsto', 1800, 1000);

-- acima do previsto: vale o real (antes: receitas 1.800 e despesas 1.400)
INSERT INTO transactions(id,user_id,description,amount,date,type,account_id,category_id,status) VALUES
  ('aaaaaaaa-3333-0000-0000-000000000023','aaaaaaaa-0000-0000-0000-0000000000a1','Mercado 2',-800,'2027-01-15','expense','aaaaaaaa-2222-0000-0000-000000000001','aaaaaaaa-4444-0000-0000-000000000001','completed'),
  ('aaaaaaaa-3333-0000-0000-000000000024','aaaaaaaa-0000-0000-0000-0000000000a1','Extra',500,'2027-01-01','income','aaaaaaaa-2222-0000-0000-000000000001','aaaaaaaa-4444-0000-0000-000000000002','completed');
DO $$ BEGIN
  IF (SELECT amount FROM transactions WHERE id='aaaaaaaa-3333-0000-0000-000000000011') <> 200
     OR (SELECT amount FROM transactions WHERE id='aaaaaaaa-3333-0000-0000-000000000012') <> -24 THEN
    RAISE EXCEPTION 'FALHA: o cenário não inverteu o resto do previsto'; END IF;
  RAISE NOTICE 'OK 3 (o resto ficou invertido: +200 e -24)';
END $$;
SELECT pg_temp.confere('4 acima do previsto', 1824, 1200);

-- apagar o que passou devolve o resto
DELETE FROM transactions WHERE id IN ('aaaaaaaa-3333-0000-0000-000000000023','aaaaaaaa-3333-0000-0000-000000000024');
SELECT pg_temp.confere('5 depois de apagar', 1800, 1000);

-- acesso: continua fechado para quem não está logado
DO $$ BEGIN
  IF has_function_privilege('anon','public.get_dashboard_metrics(uuid,date,date)','EXECUTE') THEN
    RAISE EXCEPTION 'FALHA: anon pode executar'; END IF;
  RAISE NOTICE 'OK 6 (permissões preservadas)';
END $$;

\echo '=== TODOS OS TESTES PASSARAM ==='
