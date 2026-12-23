-- =============================================================================
-- Testes da migração 20261223110000_installment_scope_edit_delete.sql (banco DESCARTÁVEL)
-- Compra em 5x no cartão (parcela 1 = mãe, todas 'completed', como no app).
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x') ON CONFLICT DO NOTHING;
INSERT INTO accounts(id,user_id,name,type,balance,credit_limit,closing_date,due_date) VALUES
  ('a2000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000a1','Cartão','credit',0,5000,5,12),
  ('a1000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Corrente','checking',0,NULL,NULL,NULL);

-- Recria a série: i1..i5, 100 cada, dia 23 de jan a mai/2027
CREATE FUNCTION public.mk_series() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  DELETE FROM transactions WHERE user_id = 'aaaaaaaa-0000-0000-0000-0000000000a1';
  INSERT INTO transactions(id,user_id,description,amount,date,type,status,account_id,installments,current_installment)
  SELECT ('11111111-0000-0000-0000-00000000000' || k)::uuid, 'aaaaaaaa-0000-0000-0000-0000000000a1', 'Lojas X', -100,
         ('2027-01-23'::date + make_interval(months => k - 1))::date, 'expense', 'completed',
         'a2000000-0000-0000-0000-000000000002', 5, k
  FROM generate_series(1, 5) k;
  UPDATE transactions SET parent_transaction_id = '11111111-0000-0000-0000-000000000001'
  WHERE user_id = 'aaaaaaaa-0000-0000-0000-0000000000a1';
  PERFORM recalculate_account_balance('a2000000-0000-0000-0000-000000000002');
END $$;
GRANT EXECUTE ON FUNCTION public.mk_series() TO authenticated;

CREATE FUNCTION public.tx(k int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('11111111-0000-0000-0000-00000000000' || k)::uuid $$;
CREATE VIEW public.v_series AS
  SELECT current_installment ci, amount, date, invoice_month im, parent_transaction_id parent
  FROM transactions WHERE user_id = 'aaaaaaaa-0000-0000-0000-0000000000a1';
GRANT SELECT ON public.v_series TO authenticated;
CREATE FUNCTION public.card_balance() RETURNS numeric LANGUAGE sql SECURITY DEFINER SET search_path = public AS
  $$ SELECT balance FROM accounts WHERE id = 'a2000000-0000-0000-0000-000000000002' $$;
GRANT EXECUTE ON FUNCTION public.card_balance() TO authenticated;

SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-0000000000a1","role":"authenticated"}',false);

\echo '--- EXCLUSÃO'
DO $$
DECLARE r record;
BEGIN
  PERFORM mk_series();
  SELECT * INTO r FROM atomic_delete_transaction('aaaaaaaa-0000-0000-0000-0000000000a1', tx(3), 'current-and-remaining');
  IF NOT r.success OR r.deleted_count <> 3 THEN RAISE EXCEPTION 'FALHA D1a: %', row_to_json(r); END IF;
  IF (SELECT array_agg(ci ORDER BY ci) FROM v_series) <> ARRAY[1,2] THEN RAISE EXCEPTION 'FALHA D1b'; END IF;
  IF card_balance() <> -200 THEN RAISE EXCEPTION 'FALHA D1c: saldo %', card_balance(); END IF;
  RAISE NOTICE 'OK D1 (esta e próximas apaga parcelas concluídas)';

  PERFORM mk_series();
  SELECT * INTO r FROM atomic_delete_transaction('aaaaaaaa-0000-0000-0000-0000000000a1', tx(3), 'all');
  IF NOT r.success OR r.deleted_count <> 5 OR EXISTS (SELECT 1 FROM v_series) THEN RAISE EXCEPTION 'FALHA D2: %', row_to_json(r); END IF;
  IF card_balance() <> 0 THEN RAISE EXCEPTION 'FALHA D2b'; END IF;
  RAISE NOTICE 'OK D2 (todas apaga as 5)';

  PERFORM mk_series();
  SELECT * INTO r FROM atomic_delete_transaction('aaaaaaaa-0000-0000-0000-0000000000a1', tx(1), 'current');
  IF NOT r.success OR r.deleted_count <> 1 THEN RAISE EXCEPTION 'FALHA D3a: %', row_to_json(r); END IF;
  IF EXISTS (SELECT 1 FROM v_series WHERE parent IS DISTINCT FROM tx(2)) OR (SELECT count(*) FROM v_series) <> 4 THEN
    RAISE EXCEPTION 'FALHA D3b: série solta'; END IF;
  -- e a série continua funcionando depois
  SELECT * INTO r FROM atomic_delete_transaction('aaaaaaaa-0000-0000-0000-0000000000a1', tx(4), 'current-and-remaining');
  IF (SELECT array_agg(ci ORDER BY ci) FROM v_series) <> ARRAY[2,3] THEN RAISE EXCEPTION 'FALHA D3c'; END IF;
  RAISE NOTICE 'OK D3 (apagar a parcela 1 mantém a série)';

  PERFORM mk_series();
  SELECT * INTO r FROM atomic_delete_transaction('aaaaaaaa-0000-0000-0000-0000000000a1', tx(2), 'current');
  IF (SELECT count(*) FROM v_series WHERE parent = tx(1)) <> 4 THEN RAISE EXCEPTION 'FALHA D4'; END IF;
  RAISE NOTICE 'OK D4 (apenas esta, parcela do meio)';
END $$;

\echo '--- EDIÇÃO'
DO $$
DECLARE r record; v_dates date[]; v_ims text[];
BEGIN
  PERFORM mk_series();
  SELECT * INTO r FROM atomic_update_transaction('aaaaaaaa-0000-0000-0000-0000000000a1', tx(3), '{"amount": -50}', 'current-and-remaining');
  IF NOT r.success THEN RAISE EXCEPTION 'FALHA E1a: %', r.error_message; END IF;
  IF (SELECT array_agg(amount ORDER BY ci) FROM v_series) <> ARRAY[-100,-100,-50,-50,-50]::numeric[] THEN RAISE EXCEPTION 'FALHA E1b'; END IF;
  IF card_balance() <> -350 THEN RAISE EXCEPTION 'FALHA E1c: %', card_balance(); END IF;
  RAISE NOTICE 'OK E1 (valor, esta e próximas)';

  PERFORM mk_series();
  SELECT * INTO r FROM atomic_update_transaction('aaaaaaaa-0000-0000-0000-0000000000a1', tx(2), '{"date": "2027-02-10"}', 'all');
  SELECT array_agg(date ORDER BY ci), array_agg(im ORDER BY ci) INTO v_dates, v_ims FROM v_series;
  IF v_dates <> ARRAY['2027-01-10','2027-02-10','2027-03-10','2027-04-10','2027-05-10']::date[] THEN RAISE EXCEPTION 'FALHA E2a: %', v_dates; END IF;
  IF (SELECT count(DISTINCT im) FROM v_series) <> 5 THEN RAISE EXCEPTION 'FALHA E2b: meses %', v_ims; END IF;
  RAISE NOTICE 'OK E2 (data em todas: cada parcela no seu mês) %', v_ims;

  PERFORM mk_series();
  SELECT * INTO r FROM atomic_update_transaction('aaaaaaaa-0000-0000-0000-0000000000a1', tx(4), '{"date": "2027-04-05"}', 'current-and-remaining');
  SELECT array_agg(date ORDER BY ci) INTO v_dates FROM v_series;
  IF v_dates <> ARRAY['2027-01-23','2027-02-23','2027-03-23','2027-04-05','2027-05-05']::date[] THEN RAISE EXCEPTION 'FALHA E3: %', v_dates; END IF;
  RAISE NOTICE 'OK E3 (data, esta e próximas)';

  PERFORM mk_series();
  SELECT array_agg(im ORDER BY ci) INTO v_ims FROM v_series;
  SELECT * INTO r FROM atomic_update_transaction('aaaaaaaa-0000-0000-0000-0000000000a1', tx(2),
    jsonb_build_object('invoice_month', to_char(to_date((SELECT im FROM v_series WHERE ci=2)||'-01','YYYY-MM-DD') + interval '1 month','YYYY-MM'), 'invoice_month_overridden', true), 'all');
  IF (SELECT array_agg(im ORDER BY ci) FROM v_series) <> ARRAY(SELECT to_char(to_date(x||'-01','YYYY-MM-DD') + interval '1 month','YYYY-MM') FROM unnest(v_ims) x) THEN
    RAISE EXCEPTION 'FALHA E4: antes % depois %', v_ims, (SELECT array_agg(im ORDER BY ci) FROM v_series); END IF;
  RAISE NOTICE 'OK E4 (mês da fatura em todas: +1 mês em cada)';

  PERFORM mk_series();
  SELECT * INTO r FROM atomic_update_transaction('aaaaaaaa-0000-0000-0000-0000000000a1', tx(2), '{"date": "2027-02-01"}', 'current');
  SELECT array_agg(date ORDER BY ci) INTO v_dates FROM v_series;
  IF v_dates <> ARRAY['2027-01-23','2027-02-01','2027-03-23','2027-04-23','2027-05-23']::date[] THEN RAISE EXCEPTION 'FALHA E5: %', v_dates; END IF;
  RAISE NOTICE 'OK E5 (apenas esta)';
END $$;

RESET ROLE;
\echo '--- SÉRIE FIXA mantém a regra (concluídas preservadas)'
DELETE FROM transactions WHERE user_id = 'aaaaaaaa-0000-0000-0000-0000000000a1';
INSERT INTO transactions(id,user_id,description,amount,date,type,status,account_id,is_fixed) VALUES
  ('22222222-0000-0000-0000-000000000000','aaaaaaaa-0000-0000-0000-0000000000a1','Aluguel',-1000,'2027-01-05','expense','pending','a1000000-0000-0000-0000-000000000001',true);
INSERT INTO transactions(id,user_id,description,amount,date,type,status,account_id,is_fixed,parent_transaction_id) VALUES
  ('22222222-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Aluguel',-1000,'2027-01-05','expense','completed','a1000000-0000-0000-0000-000000000001',true,'22222222-0000-0000-0000-000000000000'),
  ('22222222-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000a1','Aluguel',-1000,'2027-02-05','expense','pending','a1000000-0000-0000-0000-000000000001',true,'22222222-0000-0000-0000-000000000000'),
  ('22222222-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-0000000000a1','Aluguel',-1000,'2027-03-05','expense','pending','a1000000-0000-0000-0000-000000000001',true,'22222222-0000-0000-0000-000000000000');
SET ROLE authenticated;
DO $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM atomic_delete_transaction('aaaaaaaa-0000-0000-0000-0000000000a1', '22222222-0000-0000-0000-000000000001', 'current-and-remaining');
  IF NOT EXISTS (SELECT 1 FROM transactions WHERE id = '22222222-0000-0000-0000-000000000001') THEN RAISE EXCEPTION 'FALHA F1: apagou concluída da fixa'; END IF;
  IF EXISTS (SELECT 1 FROM transactions WHERE id IN ('22222222-0000-0000-0000-000000000002','22222222-0000-0000-0000-000000000003')) THEN RAISE EXCEPTION 'FALHA F2'; END IF;
  RAISE NOTICE 'OK F (fixa: pendentes apagadas, concluída mantida)';
END $$;

\echo '=== TODOS OS TESTES PASSARAM ==='
