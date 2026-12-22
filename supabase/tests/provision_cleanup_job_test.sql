-- =============================================================================
-- Testes da migração 20261222050000_provision_cleanup_job.sql (banco DESCARTÁVEL)
-- Referência fixa: 2027-01-10 (mês anterior = dezembro/2026 -> testa virada de ano)
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES
  ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x'),('bbbbbbbb-0000-0000-0000-0000000000b2','b@x') ON CONFLICT DO NOTHING;
INSERT INTO accounts(id,user_id,name,type,balance) VALUES
  ('a1000000-0000-0000-0000-0000000000a1','aaaaaaaa-0000-0000-0000-0000000000a1','A','checking',0),
  ('b1000000-0000-0000-0000-0000000000b2','bbbbbbbb-0000-0000-0000-0000000000b2','B','checking',0);

-- Usuário A
INSERT INTO transactions(id,user_id,description,amount,date,type,account_id,status,is_provision,is_fixed,parent_transaction_id) VALUES
  ('f0000000-0000-0000-0000-00000000000f','aaaaaaaa-0000-0000-0000-0000000000a1','Mercado (principal fixa)',-1000,'2026-12-05','expense','a1000000-0000-0000-0000-0000000000a1','pending',true,true,NULL),
  ('d1000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Mercado dez (filha)',-1000,'2026-12-20','expense','a1000000-0000-0000-0000-0000000000a1','pending',true,true,'f0000000-0000-0000-0000-00000000000f'),
  ('d2000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000a1','Avulsa dez pendente',-50,'2026-12-31','expense','a1000000-0000-0000-0000-0000000000a1','pending',true,false,NULL),
  ('c1000000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-0000000000a1','Dez concluída',-70,'2026-12-15','expense','a1000000-0000-0000-0000-0000000000a1','completed',true,false,NULL),
  ('9a000000-0000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-0000000000a1','Jan pendente (mês atual)',-80,'2027-01-02','expense','a1000000-0000-0000-0000-0000000000a1','pending',true,false,NULL),
  ('e1000000-0000-0000-0000-000000000005','aaaaaaaa-0000-0000-0000-0000000000a1','Out pendente (fora da janela)',-90,'2026-10-31','expense','a1000000-0000-0000-0000-0000000000a1','pending',true,false,NULL),
  ('e2000000-0000-0000-0000-000000000006','aaaaaaaa-0000-0000-0000-0000000000a1','Dez normal (não provisão)',-10,'2026-12-10','expense','a1000000-0000-0000-0000-0000000000a1','pending',false,false,NULL);
-- Usuário B
INSERT INTO transactions(id,user_id,description,amount,date,type,account_id,status,is_provision) VALUES
  ('b2000000-0000-0000-0000-000000000007','bbbbbbbb-0000-0000-0000-0000000000b2','B dez pendente',-30,'2026-12-01','expense','b1000000-0000-0000-0000-0000000000b2','pending',true);

\echo '--- 1) Pelo app (usuário A): só as do próprio usuário; regras preservadas'
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-0000000000a1","role":"authenticated"}',false);
DO $$
DECLARE n int;
BEGIN
  -- o wrapper usa a data de Brasília; para testar com data fixa usamos a função interna como sistema (abaixo).
  -- aqui só conferimos permissão: A não pode limpar B
  BEGIN
    PERFORM cleanup_expired_provisions('bbbbbbbb-0000-0000-0000-0000000000b2', '2027-01-10');
    RAISE EXCEPTION 'FALHA 1a: A limpou provisões de B';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'OK 1a (A não limpa B)';
  END;
  BEGIN
    PERFORM expire_pending_provisions(NULL, '2027-01-10');
    RAISE EXCEPTION 'FALHA 1b: usuário chamou a função interna';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'OK 1b (função interna só para o sistema)';
  END;
  BEGIN
    PERFORM cleanup_expired_provisions('aaaaaaaa-0000-0000-0000-0000000000a1'::uuid);
    -- com a versão de 1 argumento removida, a chamada resolve para (uuid, date default): permitido e protegido
    RAISE NOTICE 'OK 1c (chamada sem data cai na versão protegida)';
  END;
END $$;
RESET ROLE;

-- O job roda sem usuário logado (sistema): limpa as credenciais simuladas do teste 1
SELECT set_config('request.jwt.claims','{}',false);
\echo '--- 2) Job (todos os usuários), referência 2027-01-10 (virada de ano)'
DO $$
DECLARE n int; v_left text;
BEGIN
  n := expire_pending_provisions(NULL, '2027-01-10');
  SELECT string_agg(description, ', ' ORDER BY description) INTO v_left FROM transactions;
  IF n <> 3 THEN RAISE EXCEPTION 'FALHA 2a: apagou % (esperado 3: filha dez A, avulsa dez A, dez B). Restaram: %', n, v_left; END IF;
  IF EXISTS (SELECT 1 FROM transactions WHERE id IN ('d1000000-0000-0000-0000-000000000001','d2000000-0000-0000-0000-000000000002','b2000000-0000-0000-0000-000000000007')) THEN
    RAISE EXCEPTION 'FALHA 2b: pendentes de dezembro não foram apagadas'; END IF;
  IF (SELECT count(*) FROM transactions WHERE id IN ('f0000000-0000-0000-0000-00000000000f','c1000000-0000-0000-0000-000000000003','9a000000-0000-0000-0000-000000000004','e1000000-0000-0000-0000-000000000005','e2000000-0000-0000-0000-000000000006')) <> 5 THEN
    RAISE EXCEPTION 'FALHA 2c: apagou algo protegido. Restaram: %', v_left; END IF;
  RAISE NOTICE 'OK 2 (3 apagadas; preservadas: principal de série fixa, concluída, mês atual, fora da janela, não-provisão)';
END $$;

\echo '--- 3) Auditoria em audit_logs com as linhas apagadas (restauráveis)'
DO $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM audit_logs WHERE action='expire_pending_provisions' AND user_id='aaaaaaaa-0000-0000-0000-0000000000a1';
  IF r IS NULL THEN RAISE EXCEPTION 'FALHA 3a: sem registro de auditoria'; END IF;
  IF (r.new_values->>'deleted_count')::int <> 2 OR r.new_values->>'month' <> '2026-12' THEN RAISE EXCEPTION 'FALHA 3b: %', r.new_values; END IF;
  IF jsonb_array_length(r.old_values) <> 2 OR NOT (r.old_values @> '[{"description":"Avulsa dez pendente","amount":-50}]') THEN RAISE EXCEPTION 'FALHA 3c: %', r.old_values; END IF;
  RAISE NOTICE 'OK 3 (auditoria: % linhas de % guardadas)', jsonb_array_length(r.old_values), r.new_values->>'month';
END $$;

\echo '--- 4) Idempotente: rodar de novo não apaga nada'
DO $$
BEGIN
  IF expire_pending_provisions(NULL, '2027-01-10') <> 0 THEN RAISE EXCEPTION 'FALHA 4'; END IF;
  RAISE NOTICE 'OK 4';
END $$;

\echo '--- 5) Versão perigosa removida; anon não executa'
DO $$
BEGIN
  IF to_regprocedure('public.cleanup_expired_provisions(uuid)') IS NOT NULL THEN RAISE EXCEPTION 'FALHA 5a: versão de 1 argumento ainda existe'; END IF;
  RAISE NOTICE 'OK 5a';
END $$;
SET ROLE anon;
SELECT set_config('request.jwt.claims','{"role":"anon"}',false);
DO $$
BEGIN
  PERFORM cleanup_expired_provisions('aaaaaaaa-0000-0000-0000-0000000000a1', '2027-01-10');
  RAISE EXCEPTION 'FALHA 5b: anon executou';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'OK 5b';
END $$;
RESET ROLE;

\echo '=== TODOS OS TESTES PASSARAM ==='
