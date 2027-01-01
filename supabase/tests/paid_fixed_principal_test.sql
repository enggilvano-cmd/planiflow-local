-- =============================================================================
-- Testes da migração 20270101220000_paid_fixed_principal.sql (banco DESCARTÁVEL)
-- Cada teste lança EXCEPTION se falhar.
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x') ON CONFLICT DO NOTHING;
INSERT INTO accounts(id,user_id,name,type,balance) VALUES
  ('a1a1a1a1-0000-0000-0000-0000000000a1','aaaaaaaa-0000-0000-0000-0000000000a1','Corrente','checking',0);
INSERT INTO categories(id,user_id,name,type,color) VALUES
  ('ca000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Comunicação','expense','#111111');
CREATE FUNCTION pg_temp.ok(p_nome text, p_obtido anyelement, p_certo anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF p_obtido IS DISTINCT FROM p_certo THEN RAISE EXCEPTION 'FALHA %: obtido %, certo %', p_nome, p_obtido, p_certo; END IF;
  RAISE NOTICE 'OK %', p_nome; END $$;
CREATE FUNCTION pg_temp.paga() RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.transactions(user_id,description,amount,date,type,category_id,account_id,status,is_fixed)
  VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','Claroflex',-9.99,'2026-09-02','expense','ca000000-0000-0000-0000-000000000001',
    'a1a1a1a1-0000-0000-0000-0000000000a1','completed',true) RETURNING id $$;
CREATE FUNCTION pg_temp.saldo() RETURNS numeric LANGUAGE sql AS $$
  SELECT balance FROM public.accounts WHERE id='a1a1a1a1-0000-0000-0000-0000000000a1' $$;

SELECT set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-0000000000a1","role":"authenticated"}',false);

-- 1) Editar: a série muda, o pagamento não
DO $$ DECLARE p uuid; r record; BEGIN
  p := pg_temp.paga();
  PERFORM recalculate_account_balance('a1a1a1a1-0000-0000-0000-0000000000a1');
  SELECT * INTO r FROM atomic_edit_fixed_series('aaaaaaaa-0000-0000-0000-0000000000a1', p, '{"amount":-29.99,"day_of_month":5}');
  PERFORM pg_temp.ok('1a sucesso', r.success, true);
  PERFORM pg_temp.ok('1b série com o valor novo', (SELECT amount FROM transactions WHERE id=p), -29.99::numeric);
  PERFORM pg_temp.ok('1c dia novo', (SELECT extract(day FROM date)::int FROM transactions WHERE id=p), 5);
  PERFORM pg_temp.ok('1d modelo pendente e fixo', (SELECT status::text||is_fixed FROM transactions WHERE id=p), 'pendingtrue'::text);
  PERFORM pg_temp.ok('1e pagamento intacto, comum', (SELECT amount||' '||date||' '||status||' '||is_fixed FROM transactions
    WHERE id<>p AND parent_transaction_id IS NULL), '-9.99 2026-09-02 completed false'::text);
  PERFORM pg_temp.ok('1f saldo igual', pg_temp.saldo(), -9.99::numeric);
  SELECT * INTO r FROM atomic_edit_fixed_series('aaaaaaaa-0000-0000-0000-0000000000a1', p, '{"amount":-35}');
  PERFORM pg_temp.ok('1g segunda edição não duplica', (SELECT count(*)::int FROM transactions), 2);
  PERFORM pg_temp.ok('1h valor', (SELECT amount FROM transactions WHERE id=p), -35::numeric);
END $$;
DELETE FROM transactions;

-- 2) Edição recusada não separa nada
DO $$ DECLARE p uuid; r record; BEGIN
  p := pg_temp.paga();
  SELECT * INTO r FROM atomic_edit_fixed_series('aaaaaaaa-0000-0000-0000-0000000000a1', p, '{"account_id":"a1a1a1a1-0000-0000-0000-00000000dead"}');
  PERFORM pg_temp.ok('2a recusada', r.success, false);
  PERFORM pg_temp.ok('2b continua uma só, paga', (SELECT string_agg(status::text,',') FROM transactions), 'completed'::text);
END $$;
DELETE FROM transactions;

-- 3) Excluir a série preserva o pagamento e o saldo
DO $$ DECLARE p uuid; r record; BEGIN
  p := pg_temp.paga();
  INSERT INTO transactions(user_id,description,amount,date,type,category_id,account_id,status,is_fixed,parent_transaction_id)
  SELECT user_id,description,amount,'2027-01-02',type,category_id,account_id,'pending',true,id FROM transactions WHERE id=p;
  SELECT * INTO r FROM atomic_delete_transaction('aaaaaaaa-0000-0000-0000-0000000000a1', p, 'all');
  PERFORM pg_temp.ok('3a sucesso', r.success, true);
  PERFORM pg_temp.ok('3b só o pagamento fica', (SELECT string_agg(amount||' '||date||' '||status||' '||is_fixed,',') FROM transactions),
    '-9.99 2026-09-02 completed false'::text);
  PERFORM pg_temp.ok('3c saldo igual', pg_temp.saldo(), -9.99::numeric);
END $$;

-- 4) Auxiliar fechada para a API
SELECT pg_temp.ok('4 sem acesso direto', has_function_privilege('authenticated','public.detach_paid_principal(uuid)','EXECUTE'), false);
