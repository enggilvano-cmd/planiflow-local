-- =============================================================================
-- Testes da migração 20270101200000_fixed_series_current_year_only.sql (banco DESCARTÁVEL)
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x') ON CONFLICT DO NOTHING;
INSERT INTO accounts(id,user_id,name,type,balance) VALUES
  ('a1a1a1a1-0000-0000-0000-0000000000a1','aaaaaaaa-0000-0000-0000-0000000000a1','Corrente','checking',0);
SELECT set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-0000000000a1","role":"authenticated"}',false);
SET ROLE authenticated;

DO $$
DECLARE c record; r record; v record;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('2027-01-10'::date, 'expense', 12, '2027-12-10'::date),
    ('2027-08-31'::date, 'income',   5, '2027-12-31'::date),
    ('2027-12-05'::date, 'expense',  1, '2027-12-05'::date)) x(d, t, n, fim)
  LOOP
    SELECT * INTO r FROM atomic_create_fixed_transaction('aaaaaaaa-0000-0000-0000-0000000000a1','Fixo',100,c.d,c.t::transaction_type,NULL,'a1a1a1a1-0000-0000-0000-0000000000a1');
    IF NOT r.success THEN RAISE EXCEPTION 'FALHA: %', r.error_message; END IF;
    SELECT count(*) n, min(date) ini, max(date) fim INTO v FROM transactions WHERE parent_transaction_id = r.parent_id;
    IF v.n <> c.n OR v.ini <> c.d OR v.fim <> c.fim OR r.created_count <> c.n + 1 THEN
      RAISE EXCEPTION 'FALHA %: % lançamentos de % a %, contagem %', c.d, v.n, v.ini, v.fim, r.created_count;
    END IF;
    RAISE NOTICE 'OK % (% lançamentos até dezembro)', c.d, v.n;
  END LOOP;
END $$;
RESET ROLE;
