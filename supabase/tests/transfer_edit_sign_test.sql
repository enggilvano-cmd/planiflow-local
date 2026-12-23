-- =============================================================================
-- Testes da migração 20261223200000_transfer_edit_sign.sql (banco DESCARTÁVEL)
-- Editar valor de transferência / pagamento de fatura não pode inverter sinais.
-- Os valores são enviados como o app envia (formulário trata transferência
-- como despesa: valor NEGATIVO; pagamento recebido no cartão: POSITIVO).
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x') ON CONFLICT DO NOTHING;
INSERT INTO accounts(id,user_id,name,type,balance,credit_limit,closing_date,due_date) VALUES
  ('a1000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Corrente','checking',0,NULL,NULL,NULL),
  ('a3000000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-0000000000a1','Poupança','savings',0,NULL,NULL,NULL),
  ('a2000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000a1','Cartão','credit',0,5000,25,5);
INSERT INTO transactions(user_id,description,amount,date,type,status,account_id) VALUES
  ('aaaaaaaa-0000-0000-0000-0000000000a1','Salário',10000,'2026-12-01','income','completed','a1000000-0000-0000-0000-000000000001'),
  ('aaaaaaaa-0000-0000-0000-0000000000a1','Compra',-1000,'2026-12-02','expense','completed','a2000000-0000-0000-0000-000000000002');
SELECT recalculate_account_balance('a1000000-0000-0000-0000-000000000001');
SELECT recalculate_account_balance('a2000000-0000-0000-0000-000000000002');

CREATE FUNCTION public.bal(p uuid) RETURNS numeric LANGUAGE sql SECURITY DEFINER SET search_path = public AS
  $$ SELECT balance FROM accounts WHERE id = p $$;
GRANT EXECUTE ON FUNCTION public.bal(uuid) TO authenticated;

SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-0000000000a1","role":"authenticated"}',false);

\echo '--- TRANSFERÊNCIA ENTRE CONTAS'
DO $$
DECLARE r record; v_out uuid; v_in uuid;
  c uuid := 'a1000000-0000-0000-0000-000000000001'; p uuid := 'a3000000-0000-0000-0000-000000000003';
BEGIN
  PERFORM atomic_create_transfer('aaaaaaaa-0000-0000-0000-0000000000a1', c, p, 3000, '2026-12-23');
  SELECT id INTO v_out FROM transactions WHERE to_account_id = p;
  SELECT id INTO v_in FROM transactions WHERE linked_transaction_id = v_out;
  IF bal(c) <> 7000 OR bal(p) <> 3000 THEN RAISE EXCEPTION 'FALHA T0: %/%', bal(c), bal(p); END IF;

  -- editar pela ENTRADA (caso relatado): 3000 -> 2500
  SELECT * INTO r FROM atomic_update_transaction('aaaaaaaa-0000-0000-0000-0000000000a1', v_in, '{"amount": -2500}', 'current');
  IF NOT r.success THEN RAISE EXCEPTION 'FALHA T1a: %', r.error_message; END IF;
  IF (SELECT amount FROM transactions WHERE id = v_out) <> -2500 OR (SELECT amount FROM transactions WHERE id = v_in) <> 2500 THEN
    RAISE EXCEPTION 'FALHA T1b: saída % entrada %', (SELECT amount FROM transactions WHERE id = v_out), (SELECT amount FROM transactions WHERE id = v_in); END IF;
  IF bal(c) <> 7500 OR bal(p) <> 2500 THEN RAISE EXCEPTION 'FALHA T1c: origem % destino %', bal(c), bal(p); END IF;
  RAISE NOTICE 'OK T1 (editar pela entrada: origem 7500, destino 2500)';

  -- editar pela SAÍDA: 2500 -> 2000
  SELECT * INTO r FROM atomic_update_transaction('aaaaaaaa-0000-0000-0000-0000000000a1', v_out, '{"amount": -2000}', 'current');
  IF (SELECT amount FROM transactions WHERE id = v_out) <> -2000 OR (SELECT amount FROM transactions WHERE id = v_in) <> 2000 THEN RAISE EXCEPTION 'FALHA T2a'; END IF;
  IF bal(c) <> 8000 OR bal(p) <> 2000 THEN RAISE EXCEPTION 'FALHA T2b: % %', bal(c), bal(p); END IF;
  RAISE NOTICE 'OK T2 (editar pela saída)';

  -- só a data, pela entrada
  SELECT * INTO r FROM atomic_update_transaction('aaaaaaaa-0000-0000-0000-0000000000a1', v_in, '{"date": "2026-12-20"}', 'current');
  IF (SELECT array_agg(DISTINCT date) FROM transactions WHERE id IN (v_out, v_in)) <> ARRAY['2026-12-20'::date] THEN RAISE EXCEPTION 'FALHA T3a'; END IF;
  IF bal(c) <> 8000 OR bal(p) <> 2000 THEN RAISE EXCEPTION 'FALHA T3b'; END IF;
  RAISE NOTICE 'OK T3 (data nas duas linhas, saldos mantidos)';
END $$;

\echo '--- PAGAMENTO DE FATURA'
DO $$
DECLARE r record; v_exp uuid; v_inc uuid;
  c uuid := 'a1000000-0000-0000-0000-000000000001'; k uuid := 'a2000000-0000-0000-0000-000000000002';
  c0 numeric := bal('a1000000-0000-0000-0000-000000000001');
BEGIN
  PERFORM atomic_pay_bill('aaaaaaaa-0000-0000-0000-0000000000a1', k, c, 300, '2026-12-23', NULL, NULL, NULL, NULL);
  SELECT id INTO v_exp FROM transactions WHERE account_id = c AND type = 'expense' AND linked_transaction_id IS NOT NULL;
  SELECT id INTO v_inc FROM transactions WHERE account_id = k AND type = 'income' AND linked_transaction_id IS NOT NULL;
  IF bal(c) <> c0 - 300 OR bal(k) <> -700 THEN RAISE EXCEPTION 'FALHA P0: % %', bal(c), bal(k); END IF;

  -- editar pela linha do cartão (receita): 300 -> 400
  SELECT * INTO r FROM atomic_update_transaction('aaaaaaaa-0000-0000-0000-0000000000a1', v_inc, '{"amount": 400}', 'current');
  IF (SELECT amount FROM transactions WHERE id = v_exp) <> -400 OR (SELECT amount FROM transactions WHERE id = v_inc) <> 400 THEN
    RAISE EXCEPTION 'FALHA P1a: conta % cartão %', (SELECT amount FROM transactions WHERE id = v_exp), (SELECT amount FROM transactions WHERE id = v_inc); END IF;
  IF bal(c) <> c0 - 400 OR bal(k) <> -600 THEN RAISE EXCEPTION 'FALHA P1b: % %', bal(c), bal(k); END IF;
  RAISE NOTICE 'OK P1 (editar pelo cartão)';

  -- editar pela conta que paga (despesa): 400 -> 500
  SELECT * INTO r FROM atomic_update_transaction('aaaaaaaa-0000-0000-0000-0000000000a1', v_exp, '{"amount": -500}', 'current');
  IF (SELECT amount FROM transactions WHERE id = v_exp) <> -500 OR (SELECT amount FROM transactions WHERE id = v_inc) <> 500 THEN RAISE EXCEPTION 'FALHA P2a'; END IF;
  IF bal(c) <> c0 - 500 OR bal(k) <> -500 THEN RAISE EXCEPTION 'FALHA P2b: % %', bal(c), bal(k); END IF;
  RAISE NOTICE 'OK P2 (editar pela conta)';
END $$;

RESET ROLE;
\echo '--- REPARO de par já invertido'
ALTER TABLE transactions DISABLE TRIGGER trigger_handle_transfer_update;
UPDATE transactions SET amount = 2000 WHERE to_account_id = 'a3000000-0000-0000-0000-000000000003';
ALTER TABLE transactions ENABLE TRIGGER trigger_handle_transfer_update;
UPDATE public.transactions o
SET amount = -ABS(i.amount)
FROM public.transactions i
WHERE i.linked_transaction_id = o.id
  AND o.to_account_id IS NOT NULL
  AND (o.amount > 0 OR i.amount < 0);
DO $$ BEGIN
  IF (SELECT amount FROM transactions WHERE to_account_id = 'a3000000-0000-0000-0000-000000000003') <> -2000 THEN RAISE EXCEPTION 'FALHA R1'; END IF;
  IF bal('a1000000-0000-0000-0000-000000000001') <> (SELECT sum(amount) FROM transactions WHERE account_id='a1000000-0000-0000-0000-000000000001' AND status='completed') THEN RAISE EXCEPTION 'FALHA R2: saldo'; END IF;
  RAISE NOTICE 'OK R (saída volta a negativa, saldo recalculado)';
END $$;

\echo '=== TODOS OS TESTES PASSARAM ==='
