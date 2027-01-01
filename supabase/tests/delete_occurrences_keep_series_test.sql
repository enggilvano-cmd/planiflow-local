-- =============================================================================
-- Testes da migração 20270101210000_delete_occurrences_keep_series.sql (banco DESCARTÁVEL)
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x') ON CONFLICT DO NOTHING;
INSERT INTO accounts(id,user_id,name,type,balance) VALUES
  ('a1a1a1a1-0000-0000-0000-0000000000a1','aaaaaaaa-0000-0000-0000-0000000000a1','Corrente','checking',0);
SELECT set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-0000000000a1","role":"authenticated"}',false);
SET ROLE authenticated;

DO $$
DECLARE
  u uuid := 'aaaaaaaa-0000-0000-0000-0000000000a1';
  p uuid; r record; jan uuid; v_saldo numeric;
BEGIN
  -- 1) "Todas", sem nenhuma paga
  SELECT parent_id INTO p FROM atomic_create_fixed_transaction(u,'Aluguel',100,'2027-01-10','expense',NULL,'a1a1a1a1-0000-0000-0000-0000000000a1');
  SELECT * INTO r FROM atomic_delete_transaction(u,(SELECT id FROM transactions WHERE parent_transaction_id=p AND date='2027-03-10'),'all');
  IF NOT r.success OR r.deleted_count <> 12 THEN RAISE EXCEPTION 'FALHA 1a: %', r; END IF;
  IF NOT EXISTS (SELECT 1 FROM transactions WHERE id=p AND is_fixed AND status='pending') THEN RAISE EXCEPTION 'FALHA 1b: recorrência removida'; END IF;
  RAISE NOTICE 'OK 1 (todas: 12 apagadas, recorrência mantida)';

  -- 2) "Todas", com janeiro pago: a paga e o saldo ficam, ligada à série
  SELECT parent_id INTO p FROM atomic_create_fixed_transaction(u,'Internet',50,'2027-01-10','expense',NULL,'a1a1a1a1-0000-0000-0000-0000000000a1');
  SELECT id INTO jan FROM transactions WHERE parent_transaction_id=p AND date='2027-01-10';
  PERFORM atomic_update_transaction(u,jan,'{"status":"completed"}','current');
  SELECT balance INTO v_saldo FROM accounts;
  SELECT * INTO r FROM atomic_delete_transaction(u,(SELECT id FROM transactions WHERE parent_transaction_id=p AND date='2027-05-10'),'all');
  IF r.deleted_count <> 11 THEN RAISE EXCEPTION 'FALHA 2a: %', r; END IF;
  IF NOT EXISTS (SELECT 1 FROM transactions WHERE id=jan AND is_fixed AND parent_transaction_id=p) THEN RAISE EXCEPTION 'FALHA 2b: paga alterada'; END IF;
  IF NOT EXISTS (SELECT 1 FROM transactions WHERE id=p) THEN RAISE EXCEPTION 'FALHA 2c: recorrência removida'; END IF;
  IF (SELECT balance FROM accounts) <> v_saldo THEN RAISE EXCEPTION 'FALHA 2d: saldo mudou'; END IF;
  RAISE NOTICE 'OK 2 (paga, saldo e recorrência mantidos)';

  -- 3) "Esta e próximas" a partir do 1º mês
  SELECT parent_id INTO p FROM atomic_create_fixed_transaction(u,'Luz',70,'2027-01-10','expense',NULL,'a1a1a1a1-0000-0000-0000-0000000000a1');
  PERFORM atomic_delete_transaction(u,(SELECT id FROM transactions WHERE parent_transaction_id=p AND date='2027-04-10'),'current-and-remaining');
  IF (SELECT count(*) FROM transactions WHERE parent_transaction_id=p) <> 3 THEN RAISE EXCEPTION 'FALHA 3a'; END IF;
  PERFORM atomic_delete_transaction(u,(SELECT id FROM transactions WHERE parent_transaction_id=p AND date='2027-01-10'),'current-and-remaining');
  IF NOT EXISTS (SELECT 1 FROM transactions WHERE id=p) OR EXISTS (SELECT 1 FROM transactions WHERE parent_transaction_id=p) THEN RAISE EXCEPTION 'FALHA 3b'; END IF;
  RAISE NOTICE 'OK 3 (esta e próximas)';

  -- 4) Pelo Planejamento (o próprio principal): a série sai
  SELECT parent_id INTO p FROM atomic_create_fixed_transaction(u,'Gás',30,'2027-01-10','expense',NULL,'a1a1a1a1-0000-0000-0000-0000000000a1');
  PERFORM atomic_delete_transaction(u,p,'all');
  IF EXISTS (SELECT 1 FROM transactions WHERE id=p OR parent_transaction_id=p) THEN RAISE EXCEPTION 'FALHA 4'; END IF;
  RAISE NOTICE 'OK 4 (Planejamento remove a série)';
END $$;
RESET ROLE;
