-- =============================================================================
-- Testes da migração 20270101100000_planning_edit_fixes.sql (banco DESCARTÁVEL)
-- Cada teste lança EXCEPTION se falhar.
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x') ON CONFLICT DO NOTHING;
INSERT INTO accounts(id,user_id,name,type,balance) VALUES
  ('a1a1a1a1-0000-0000-0000-0000000000a1','aaaaaaaa-0000-0000-0000-0000000000a1','Corrente','checking',0);
INSERT INTO categories(id,user_id,name,type,color) VALUES
  ('ca000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Mercado','expense','#111111'),
  ('ca000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000a1','Lazer','expense','#222222'),
  ('ca000000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-0000000000a1','Saúde','expense','#333333');

CREATE FUNCTION pg_temp.fixa(p_desc text, p_v numeric, p_d date, p_cat int, p_prev boolean) RETURNS uuid LANGUAGE sql AS $$
  SELECT parent_id FROM public.atomic_create_fixed_transaction('aaaaaaaa-0000-0000-0000-0000000000a1', p_desc, p_v, p_d, 'expense',
    ('ca000000-0000-0000-0000-00000000000'||p_cat)::uuid, 'a1a1a1a1-0000-0000-0000-0000000000a1', 'pending', p_prev) $$;
CREATE FUNCTION pg_temp.gasto(p_v numeric, p_d date, p_cat int) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.transactions(user_id,description,amount,date,type,category_id,account_id,status)
  VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','compra',-p_v,p_d,'expense',('ca000000-0000-0000-0000-00000000000'||p_cat)::uuid,
    'a1a1a1a1-0000-0000-0000-0000000000a1','completed') RETURNING id $$;
-- valor do mês p_m (AAAA-MM) da série
CREATE FUNCTION pg_temp.v(p_pai uuid, p_m text) RETURNS numeric LANGUAGE sql AS $$
  SELECT amount FROM public.transactions WHERE parent_transaction_id = p_pai AND to_char(date,'YYYY-MM') = p_m $$;
CREATE FUNCTION pg_temp.filha(p_pai uuid, p_m text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM public.transactions WHERE parent_transaction_id = p_pai AND to_char(date,'YYYY-MM') = p_m $$;
CREATE FUNCTION pg_temp.serie(p_pai uuid, p_u jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r record; BEGIN
  SELECT * INTO r FROM public.atomic_edit_fixed_series('aaaaaaaa-0000-0000-0000-0000000000a1', p_pai, p_u);
  IF NOT r.success THEN RAISE EXCEPTION 'edição da série recusada: %', r.error_message; END IF; END $$;
CREATE FUNCTION pg_temp.editar(p_id uuid, p_u jsonb, p_s text DEFAULT 'current') RETURNS void LANGUAGE plpgsql AS $$
DECLARE r record; BEGIN
  SELECT * INTO r FROM public.atomic_update_transaction('aaaaaaaa-0000-0000-0000-0000000000a1', p_id, p_u, p_s);
  IF NOT r.success THEN RAISE EXCEPTION 'edição recusada: %', r.error_message; END IF; END $$;
CREATE FUNCTION pg_temp.ok(p_nome text, p_obtido anyelement, p_certo anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF p_obtido IS DISTINCT FROM p_certo THEN RAISE EXCEPTION 'FALHA %: obtido %, certo %', p_nome, p_obtido, p_certo; END IF;
  RAISE NOTICE 'OK %', p_nome; END $$;

SELECT set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-0000000000a1","role":"authenticated"}',false);
SET ROLE authenticated;

-- 1) Previsto: editar mantém o desconto do já gasto
DO $$ DECLARE p uuid; e uuid; l uuid; BEGIN
  p := pg_temp.fixa('Mercado',1000,'2027-01-05',1,true);
  l := pg_temp.fixa('Lazer',500,'2027-01-05',2,true);
  e := pg_temp.gasto(300,'2027-01-10',1);
  PERFORM pg_temp.ok('1a desconto', pg_temp.v(p,'2027-01'), -700::numeric);
  PERFORM pg_temp.serie(p,'{"amount":-1200}');
  PERFORM pg_temp.ok('1b mês com gasto', pg_temp.v(p,'2027-01'), -900::numeric);
  PERFORM pg_temp.ok('1c outros meses', pg_temp.v(p,'2027-02'), -1200::numeric);
  PERFORM pg_temp.ok('1d principal', (SELECT amount FROM transactions WHERE id=p), -1200::numeric);
  PERFORM pg_temp.serie(p,'{"description":"Feira"}');
  PERFORM pg_temp.ok('1e só o nome não mexe no valor', pg_temp.v(p,'2027-01'), -900::numeric);

  -- 2) Categoria / mês do gasto
  PERFORM pg_temp.editar(e,'{"category_id":"ca000000-0000-0000-0000-000000000002"}');
  PERFORM pg_temp.ok('2a devolve', pg_temp.v(p,'2027-01'), -1200::numeric);
  PERFORM pg_temp.ok('2b desconta', pg_temp.v(l,'2027-01'), -200::numeric);
  PERFORM pg_temp.editar(e,'{"category_id":"ca000000-0000-0000-0000-000000000001","date":"2027-02-10","amount":100}');
  PERFORM pg_temp.ok('2c', pg_temp.v(l,'2027-01'), -500::numeric);
  PERFORM pg_temp.ok('2d', pg_temp.v(p,'2027-01'), -1200::numeric);
  PERFORM pg_temp.ok('2e', pg_temp.v(p,'2027-02'), -1100::numeric);
  PERFORM pg_temp.editar(e,'{"amount":150}');
  PERFORM pg_temp.ok('2f só valor', pg_temp.v(p,'2027-02'), -1050::numeric);
  DELETE FROM transactions WHERE id=e;
  PERFORM pg_temp.ok('2g excluir', pg_temp.v(p,'2027-02'), -1200::numeric);

  -- estourado: continua com a sobra positiva, como o gatilho faz
  e := pg_temp.gasto(1500,'2027-03-10',1);
  PERFORM pg_temp.serie(p,'{"amount":1400}');
  PERFORM pg_temp.ok('2h estourado', pg_temp.v(p,'2027-03'), 100::numeric);
  -- "apenas esta": o valor digitado no mês vale como foi digitado
  PERFORM pg_temp.editar(pg_temp.filha(p,'2027-03'),'{"amount":250}');
  PERFORM pg_temp.ok('2i apenas esta', pg_temp.v(p,'2027-03'), -250::numeric);
  -- categoria da própria série
  PERFORM pg_temp.serie(l,'{"category_id":"ca000000-0000-0000-0000-000000000003"}');
  PERFORM pg_temp.ok('2j categoria da série sem gastos', pg_temp.v(l,'2027-01'), -500::numeric);
END $$;
DELETE FROM transactions;

-- 3) Criar previsto com gasto no mês
DO $$ DECLARE p uuid; q uuid; BEGIN
  PERFORM pg_temp.gasto(200,'2027-03-02',2);
  p := pg_temp.fixa('Lazer',800,'2027-03-10',2,true);
  PERFORM pg_temp.ok('3a 1º mês', pg_temp.v(p,'2027-03'), -600::numeric);
  PERFORM pg_temp.ok('3b seguintes', pg_temp.v(p,'2027-04'), -800::numeric);
  q := pg_temp.fixa('Lazer 2',100,'2027-03-10',2,true);
  PERFORM pg_temp.ok('3c 2º previsto não desconta em dobro', pg_temp.v(q,'2027-03'), -100::numeric);
END $$;
DELETE FROM transactions;

-- 4) Lançamentos: pagos preservados, dia igual, Planejamento acompanha
DO $$ DECLARE p uuid; s numeric; BEGIN
  p := pg_temp.fixa('Aluguel',100,'2027-01-31',1,false);
  PERFORM pg_temp.editar(pg_temp.filha(p,'2027-01'),'{"status":"completed"}');
  PERFORM pg_temp.editar(pg_temp.filha(p,'2027-04'),'{"status":"completed"}');
  SELECT balance INTO s FROM accounts;
  PERFORM pg_temp.editar(pg_temp.filha(p,'2027-03'),'{"amount":-150,"date":"2027-03-05"}','all');
  PERFORM pg_temp.ok('4a pago antes', pg_temp.v(p,'2027-01'), -100::numeric);
  PERFORM pg_temp.ok('4b pago depois', pg_temp.v(p,'2027-04'), -100::numeric);
  PERFORM pg_temp.ok('4c saldo', (SELECT balance FROM accounts), s);
  PERFORM pg_temp.ok('4d dias', (SELECT count(*) FROM transactions WHERE parent_transaction_id=p AND status='pending' AND extract(day FROM date)<>5), 0::bigint);
  PERFORM pg_temp.ok('4e um por mês', (SELECT count(DISTINCT date_trunc('month',date)) FROM transactions WHERE parent_transaction_id=p), 12::bigint);
  PERFORM pg_temp.ok('4f principal', (SELECT amount||' '||date||' '||status FROM transactions WHERE id=p), '-150.00 2027-01-05 pending'::text);
  PERFORM pg_temp.editar(pg_temp.filha(p,'2027-03'),'{"amount":170}','current-and-remaining');
  PERFORM pg_temp.ok('4g anterior intacto', pg_temp.v(p,'2027-02'), -150::numeric);
  PERFORM pg_temp.ok('4h próximas', pg_temp.v(p,'2027-05'), -170::numeric);
  PERFORM pg_temp.ok('4i pago depois', pg_temp.v(p,'2027-04'), -100::numeric);
  PERFORM pg_temp.editar(pg_temp.filha(p,'2027-06'),'{"amount":1}');
  PERFORM pg_temp.ok('4j apenas esta não muda o plano', (SELECT amount FROM transactions WHERE id=p), -170::numeric);
  -- um mês para a frente, mesmo dia (esbarrava no índice único), e de volta
  PERFORM pg_temp.editar(pg_temp.filha(p,'2027-05'),'{"date":"2027-06-05"}','current-and-remaining');
  PERFORM pg_temp.ok('4k um mês à frente', (SELECT max(date) FROM transactions WHERE parent_transaction_id=p), '2028-01-05'::date);
  PERFORM pg_temp.editar(pg_temp.filha(p,'2027-06'),'{"date":"2027-05-05"}','current-and-remaining');
  PERFORM pg_temp.ok('4l de volta', (SELECT max(date) FROM transactions WHERE parent_transaction_id=p), '2027-12-05'::date);
END $$;
DELETE FROM transactions;

-- 4) previstos em "todas": meses com gasto continuam descontados
DO $$ DECLARE p uuid; BEGIN
  p := pg_temp.fixa('Mercado',1000,'2027-01-05',1,true);
  PERFORM pg_temp.gasto(300,'2027-02-10',1);
  PERFORM pg_temp.editar(pg_temp.filha(p,'2027-01'),'{"amount":1200}','all');
  PERFORM pg_temp.ok('4m previsto em todas', pg_temp.v(p,'2027-02'), -900::numeric);
END $$;
DELETE FROM transactions;

-- 5) Dias 29/30/31
DO $$ DECLARE p uuid; r record; BEGIN
  p := pg_temp.fixa('Cartório',100,'2027-02-10',1,false);
  PERFORM pg_temp.serie(p,'{"day_of_month":31}');
  PERFORM pg_temp.ok('5a fevereiro', (SELECT date FROM transactions WHERE id=pg_temp.filha(p,'2027-02')), '2027-02-28'::date);
  PERFORM pg_temp.ok('5b março', (SELECT date FROM transactions WHERE id=pg_temp.filha(p,'2027-03')), '2027-03-31'::date);
  PERFORM pg_temp.serie(p,'{"date":"2027-02-30"}');
  PERFORM pg_temp.ok('5c app antigo (30/02)', (SELECT date FROM transactions WHERE id=pg_temp.filha(p,'2027-03')), '2027-03-30'::date);
  SELECT * INTO r FROM atomic_edit_fixed_series('aaaaaaaa-0000-0000-0000-0000000000a1', p, '{"day_of_month":32}');
  PERFORM pg_temp.ok('5d dia inválido', r.success, false);
  p := pg_temp.fixa('Dia 30',100,'2027-01-30',1,false);
  PERFORM pg_temp.ok('5e criação: março no dia 30', (SELECT date FROM transactions WHERE id=pg_temp.filha(p,'2027-03')), '2027-03-30'::date);
END $$;
DELETE FROM transactions;

-- 6) Ligar / desligar "valor previsto" (datas relativas a hoje)
DO $$ DECLARE p uuid; h date := (now() AT TIME ZONE 'America/Sao_Paulo')::date; m text := to_char(h,'YYYY-MM');
  ant date := (date_trunc('month',h) - interval '1 month')::date; r record; BEGIN
  p := pg_temp.fixa('Farmácia',400,h,3,false);
  INSERT INTO transactions(user_id,description,amount,date,type,category_id,account_id,status,is_fixed,parent_transaction_id)
  SELECT user_id,description,amount,ant,type,category_id,account_id,'pending',true,id FROM transactions WHERE id=p;  -- atrasada
  PERFORM pg_temp.gasto(150,h,3);
  PERFORM pg_temp.serie(p,'{"is_provision":true}');
  PERFORM pg_temp.ok('6a ligado desconta o mês', pg_temp.v(p,m), -250::numeric);
  PERFORM pg_temp.ok('6b atrasada não vira previsto', (SELECT is_provision FROM transactions WHERE id=pg_temp.filha(p,to_char(ant,'YYYY-MM'))), false);
  PERFORM pg_temp.ok('6c principal', (SELECT is_provision FROM transactions WHERE id=p), true);
  PERFORM pg_temp.serie(p,'{"is_provision":false}');
  PERFORM pg_temp.ok('6d desligado volta ao cheio', pg_temp.v(p,m), -400::numeric);
  UPDATE transactions SET category_id=NULL WHERE id=p;
  SELECT * INTO r FROM atomic_edit_fixed_series('aaaaaaaa-0000-0000-0000-0000000000a1', p, '{"is_provision":true}');
  PERFORM pg_temp.ok('6e sem categoria', r.error_message, 'Categoria é obrigatória para valores previstos'::text);
END $$;
RESET ROLE;

-- 7) Auxiliares fechadas para a API
SELECT pg_temp.ok('7 sem acesso direto', bool_or(has_function_privilege('authenticated', f, 'EXECUTE')), false)
FROM unnest(ARRAY['public.shift_month_provision(uuid,uuid,date,numeric)','public.provision_spent(uuid)','public.month_real_total(uuid,uuid,date)','public.find_month_provision(uuid,uuid,date)']) f;
