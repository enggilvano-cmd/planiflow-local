-- =============================================================================
-- Testes da migração 20261222060000_renew_fixed_job.sql (banco DESCARTÁVEL)
-- Pré-requisito: stub do schema cron (o postgres puro não tem pg_cron) — ver
-- bloco abaixo, criado só se o schema não existir.
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES
  ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x') ON CONFLICT DO NOTHING;
INSERT INTO accounts(id,user_id,name,type,balance) VALUES
  ('a1000000-0000-0000-0000-0000000000a1','aaaaaaaa-0000-0000-0000-0000000000a1','A','checking',500);

INSERT INTO transactions(id,user_id,description,amount,date,type,account_id,status,is_fixed,is_provision,parent_transaction_id) VALUES
  -- principal dia 31, concluída em 2026 (afeta saldo; não pode mudar)
  ('f1000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Aluguel',-1000,'2026-01-31','expense','a1000000-0000-0000-0000-0000000000a1','completed',true,false,NULL),
  -- principal provisão
  ('f2000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000a1','Mercado',-300,'2026-03-05','expense','a1000000-0000-0000-0000-0000000000a1','pending',true,true,NULL),
  -- principal criada já em 2027 (maio): só junho em diante
  ('f3000000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-0000000000a1','Academia',-100,'2027-05-10','expense','a1000000-0000-0000-0000-0000000000a1','pending',true,false,NULL),
  -- transferência fixa: ignorada
  ('f4000000-0000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-0000000000a1','Poupança',-50,'2026-01-10','transfer','a1000000-0000-0000-0000-0000000000a1','pending',true,false,NULL),
  -- filho de 2027 já existente (março do Aluguel, dia diferente): não duplica
  ('c1000000-0000-0000-0000-000000000005','aaaaaaaa-0000-0000-0000-0000000000a1','Aluguel',-1000,'2027-03-15','expense','a1000000-0000-0000-0000-0000000000a1','pending',true,false,'f1000000-0000-0000-0000-000000000001');

\echo '--- 1) Usuário logado não executa'
SET ROLE authenticated;
DO $$ BEGIN
  PERFORM renew_fixed_transactions(2027);
  RAISE EXCEPTION 'FALHA 1: authenticated executou';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'OK 1';
END $$;
RESET ROLE;

\echo '--- 2) Geração 2027'
DO $$
DECLARE n int; v_bal numeric;
BEGIN
  n := renew_fixed_transactions(2027);
  -- Aluguel 11 (março já existia) + Mercado 12 + Academia 7 (jun–dez) = 30
  IF n <> 30 THEN RAISE EXCEPTION 'FALHA 2a: gerou % (esperado 30)', n; END IF;
  RAISE NOTICE 'OK 2a (30 gerados)';

  IF (SELECT date FROM transactions WHERE parent_transaction_id='f1000000-0000-0000-0000-000000000001' AND date BETWEEN '2027-02-01' AND '2027-02-28') <> '2027-02-28'
    THEN RAISE EXCEPTION 'FALHA 2b: dia 31 em fevereiro'; END IF;
  IF (SELECT date FROM transactions WHERE parent_transaction_id='f1000000-0000-0000-0000-000000000001' AND date BETWEEN '2027-04-01' AND '2027-04-30') <> '2027-04-30'
    THEN RAISE EXCEPTION 'FALHA 2c: dia 31 em abril'; END IF;
  RAISE NOTICE 'OK 2b/2c (dia limitado ao fim do mês)';

  IF EXISTS (SELECT 1 FROM transactions WHERE parent_transaction_id IS NOT NULL AND date >= '2027-01-01' AND status <> 'pending')
    THEN RAISE EXCEPTION 'FALHA 2d: filho não pendente'; END IF;
  IF EXISTS (SELECT 1 FROM transactions WHERE parent_transaction_id='f2000000-0000-0000-0000-000000000002' AND (NOT is_provision OR NOT is_fixed))
    THEN RAISE EXCEPTION 'FALHA 2e: provisão/is_fixed não herdados'; END IF;
  IF EXISTS (SELECT 1 FROM transactions WHERE parent_transaction_id='f3000000-0000-0000-0000-000000000003' AND date < '2027-06-01')
    THEN RAISE EXCEPTION 'FALHA 2f: gerou antes/no mês do principal'; END IF;
  IF EXISTS (SELECT 1 FROM transactions WHERE parent_transaction_id='f4000000-0000-0000-0000-000000000004')
    THEN RAISE EXCEPTION 'FALHA 2g: transferência gerada'; END IF;
  IF (SELECT count(*) FROM transactions WHERE parent_transaction_id='f1000000-0000-0000-0000-000000000001' AND date BETWEEN '2027-03-01' AND '2027-03-31') <> 1
    THEN RAISE EXCEPTION 'FALHA 2h: março duplicado'; END IF;
  SELECT balance INTO v_bal FROM accounts WHERE id='a1000000-0000-0000-0000-0000000000a1';
  IF v_bal <> 500 THEN RAISE EXCEPTION 'FALHA 2i: saldo mudou (%)', v_bal; END IF;
  RAISE NOTICE 'OK 2d–2i (pendentes, herança, limites, sem transferência, sem duplicata, saldo intacto)';
END $$;

\echo '--- 3) Idempotência'
DO $$
DECLARE n int;
BEGIN
  n := renew_fixed_transactions(2027);
  IF n <> 0 THEN RAISE EXCEPTION 'FALHA 3: 2ª execução gerou %', n; END IF;
  RAISE NOTICE 'OK 3 (2ª execução gera 0)';
END $$;

\echo '--- 4) Ano inválido e job agendado'
DO $$ BEGIN
  PERFORM renew_fixed_transactions(1990);
  RAISE EXCEPTION 'FALHA 4a';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM LIKE 'FALHA%' THEN RAISE; END IF;
  RAISE NOTICE 'OK 4a (ano inválido recusado)';
END $$;
DO $$ BEGIN
  IF (SELECT count(*) FROM cron.job WHERE jobname='planiflow-renew-fixed-transactions' AND schedule='0 7 * 12 *') <> 1
    THEN RAISE EXCEPTION 'FALHA 4b: job não agendado (ou duplicado)'; END IF;
  RAISE NOTICE 'OK 4b (job único)';
END $$;

\echo 'TODOS OS TESTES PASSARAM'
