-- =============================================================================
-- Testes da migração 20261224100000_account_delete_pairs.sql (banco DESCARTÁVEL)
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES
  ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x'),
  ('bbbbbbbb-0000-0000-0000-0000000000b2','b@x') ON CONFLICT DO NOTHING;

CREATE FUNCTION public.zz_setup() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  DELETE FROM transactions WHERE user_id IN ('aaaaaaaa-0000-0000-0000-0000000000a1','bbbbbbbb-0000-0000-0000-0000000000b2');
  DELETE FROM accounts WHERE user_id IN ('aaaaaaaa-0000-0000-0000-0000000000a1','bbbbbbbb-0000-0000-0000-0000000000b2');
  INSERT INTO accounts(id,user_id,name,type,balance,credit_limit) VALUES
    ('a0000000-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-0000000000a1','Conta A','checking',0,NULL),
    ('b0000000-0000-0000-0000-00000000000b','aaaaaaaa-0000-0000-0000-0000000000a1','Conta B','checking',0,NULL),
    ('c0000000-0000-0000-0000-00000000000c','aaaaaaaa-0000-0000-0000-0000000000a1','Cartão','credit',0,5000),
    ('d0000000-0000-0000-0000-00000000000d','bbbbbbbb-0000-0000-0000-0000000000b2','Conta do outro','checking',0,NULL);
  INSERT INTO transactions(id,user_id,description,amount,date,type,status,account_id,to_account_id,linked_transaction_id) VALUES
    ('10000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Inicial A',1000,'2026-12-01','income','completed','a0000000-0000-0000-0000-00000000000a',NULL,NULL),
    ('10000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000a1','Inicial B',500,'2026-12-01','income','completed','b0000000-0000-0000-0000-00000000000b',NULL,NULL),
    -- A -> B 300
    ('20000000-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-0000000000a1','A->B',-300,'2026-12-10','transfer','completed','a0000000-0000-0000-0000-00000000000a','b0000000-0000-0000-0000-00000000000b',NULL),
    ('20000000-0000-0000-0000-00000000000b','aaaaaaaa-0000-0000-0000-0000000000a1','A->B',300,'2026-12-10','transfer','completed','b0000000-0000-0000-0000-00000000000b',NULL,'20000000-0000-0000-0000-00000000000a'),
    -- B -> A 50
    ('30000000-0000-0000-0000-00000000000b','aaaaaaaa-0000-0000-0000-0000000000a1','B->A',-50,'2026-12-11','transfer','completed','b0000000-0000-0000-0000-00000000000b','a0000000-0000-0000-0000-00000000000a',NULL),
    ('30000000-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-0000000000a1','B->A',50,'2026-12-11','transfer','completed','a0000000-0000-0000-0000-00000000000a',NULL,'30000000-0000-0000-0000-00000000000b'),
    -- compra no cartão 200 e pagamento da fatura pela conta B (despesa no banco <-> receita no cartão)
    ('40000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Compra',-200,'2026-12-05','expense','completed','c0000000-0000-0000-0000-00000000000c',NULL,NULL),
    ('50000000-0000-0000-0000-00000000000b','aaaaaaaa-0000-0000-0000-0000000000a1','Pagamento fatura',-200,'2026-12-12','expense','completed','b0000000-0000-0000-0000-00000000000b',NULL,NULL),
    ('50000000-0000-0000-0000-00000000000c','aaaaaaaa-0000-0000-0000-0000000000a1','Pagamento fatura',200,'2026-12-12','income','completed','c0000000-0000-0000-0000-00000000000c',NULL,'50000000-0000-0000-0000-00000000000b');
  UPDATE transactions SET linked_transaction_id='50000000-0000-0000-0000-00000000000c' WHERE id='50000000-0000-0000-0000-00000000000b';
  PERFORM recalculate_account_balance(id) FROM accounts WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1';
END $$;
GRANT EXECUTE ON FUNCTION public.zz_setup() TO authenticated;

CREATE FUNCTION public.zz_bal(p uuid) RETURNS numeric LANGUAGE sql SECURITY DEFINER SET search_path=public AS $$ SELECT balance FROM accounts WHERE id=p $$;
CREATE FUNCTION public.zz_sum(p uuid) RETURNS numeric LANGUAGE sql SECURITY DEFINER SET search_path=public AS
  $$ SELECT coalesce(sum(amount),0) FROM transactions WHERE account_id=p AND status='completed' $$;
CREATE FUNCTION public.zz_orphans() RETURNS bigint LANGUAGE sql SECURITY DEFINER SET search_path=public AS $$
  SELECT count(*) FROM transactions WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1' AND (
    (type='transfer' AND amount > 0 AND linked_transaction_id IS NULL) OR (type='transfer' AND amount < 0 AND to_account_id IS NULL)) $$;
GRANT EXECUTE ON FUNCTION public.zz_bal(uuid), public.zz_sum(uuid), public.zz_orphans() TO authenticated;

SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-0000000000a1","role":"authenticated"}',false);

DO $$
DECLARE r record;
BEGIN
  PERFORM zz_setup();
  IF zz_bal('b0000000-0000-0000-0000-00000000000b') <> 550 THEN RAISE EXCEPTION 'setup: saldo B %', zz_bal('b0000000-0000-0000-0000-00000000000b'); END IF;

  -- P: prévia antes de excluir a Conta A
  SELECT * INTO r FROM account_deletion_preview('a0000000-0000-0000-0000-00000000000a');
  IF r.own_count <> 3 OR r.linked_count <> 2 OR r.linked_accounts <> ARRAY['Conta B'] THEN
    RAISE EXCEPTION 'FALHA P: %', row_to_json(r); END IF;
  RAISE NOTICE 'OK P (prévia: 3 lançamentos da conta, 2 ligados em Conta B)';

  -- T1: excluir a Conta A remove os dois lados das transferências e recalcula B
  DELETE FROM accounts WHERE id='a0000000-0000-0000-0000-00000000000a';
  IF zz_orphans() <> 0 THEN RAISE EXCEPTION 'FALHA T1a: % transferências pela metade', zz_orphans(); END IF;
  IF zz_bal('b0000000-0000-0000-0000-00000000000b') <> zz_sum('b0000000-0000-0000-0000-00000000000b')
     OR zz_bal('b0000000-0000-0000-0000-00000000000b') <> 300 THEN
    RAISE EXCEPTION 'FALHA T1b: saldo B % (soma %)', zz_bal('b0000000-0000-0000-0000-00000000000b'), zz_sum('b0000000-0000-0000-0000-00000000000b'); END IF;
  RAISE NOTICE 'OK T1 (sem transferência pela metade; B = 500 - 200 do pagamento = 300)';

  -- T2: excluir o cartão remove o pagamento da fatura no banco e recalcula B
  PERFORM zz_setup();
  DELETE FROM accounts WHERE id='c0000000-0000-0000-0000-00000000000c';
  IF EXISTS (SELECT 1 FROM transactions WHERE id='50000000-0000-0000-0000-00000000000b') THEN RAISE EXCEPTION 'FALHA T2a: pagamento ficou no banco'; END IF;
  IF zz_bal('b0000000-0000-0000-0000-00000000000b') <> 750 THEN RAISE EXCEPTION 'FALHA T2b: saldo B %', zz_bal('b0000000-0000-0000-0000-00000000000b'); END IF;
  RAISE NOTICE 'OK T2 (excluir cartão remove o pagamento ligado; B volta a 750)';

  -- T3: excluir o banco que pagou remove a receita de pagamento no cartão
  PERFORM zz_setup();
  DELETE FROM accounts WHERE id='b0000000-0000-0000-0000-00000000000b';
  IF EXISTS (SELECT 1 FROM transactions WHERE id='50000000-0000-0000-0000-00000000000c') THEN RAISE EXCEPTION 'FALHA T3a: pagamento ficou no cartão'; END IF;
  IF zz_bal('c0000000-0000-0000-0000-00000000000c') <> -200 OR zz_bal('a0000000-0000-0000-0000-00000000000a') <> 1000 THEN
    RAISE EXCEPTION 'FALHA T3b: cartão % A %', zz_bal('c0000000-0000-0000-0000-00000000000c'), zz_bal('a0000000-0000-0000-0000-00000000000a'); END IF;
  RAISE NOTICE 'OK T3 (excluir B remove os ligados em A e no cartão; saldos recalculados)';
END $$;

-- T4: outro usuário não vê nem apaga
DO $$
DECLARE r record;
BEGIN
  PERFORM zz_setup(); -- como o dono (usuário A)
  PERFORM set_config('request.jwt.claims','{"sub":"bbbbbbbb-0000-0000-0000-0000000000b2","role":"authenticated"}',false);
  SELECT * INTO r FROM account_deletion_preview('a0000000-0000-0000-0000-00000000000a');
  IF r.own_count <> 0 OR r.linked_count <> 0 THEN RAISE EXCEPTION 'FALHA T4a: prévia vazou %', row_to_json(r); END IF;
  DELETE FROM accounts WHERE id='a0000000-0000-0000-0000-00000000000a';
  -- confere como o dono (a RLS esconderia as linhas do usuário B)
  PERFORM set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-0000000000a1","role":"authenticated"}',false);
  IF NOT EXISTS (SELECT 1 FROM accounts WHERE id='a0000000-0000-0000-0000-00000000000a')
     OR NOT EXISTS (SELECT 1 FROM transactions WHERE id='20000000-0000-0000-0000-00000000000b') THEN RAISE EXCEPTION 'FALHA T4b: outro usuário apagou'; END IF;
  RAISE NOTICE 'OK T4 (outro usuário não vê a prévia nem apaga nada)';
END $$;

RESET ROLE;
\echo '=== TODOS OS TESTES PASSARAM ==='
