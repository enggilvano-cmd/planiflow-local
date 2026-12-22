-- =============================================================================
-- Testes da migração 20261222080000_restore_user_backup.sql (banco DESCARTÁVEL)
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES
  ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x'),
  ('bbbbbbbb-0000-0000-0000-0000000000b2','b@x') ON CONFLICT DO NOTHING;
INSERT INTO user_settings(user_id, currency, theme, language) VALUES
  ('aaaaaaaa-0000-0000-0000-0000000000a1','BRL','light','pt-BR'),
  ('bbbbbbbb-0000-0000-0000-0000000000b2','BRL','light','pt-BR')
ON CONFLICT DO NOTHING;

-- Dados do usuário A (estado "salvo no backup")
INSERT INTO accounts(id,user_id,name,type,balance,color,limit_amount) VALUES
  ('a1000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Corrente','checking',900,'#111',100000),
  ('a2000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000a1','Poupança','savings',100,'#222',NULL);
INSERT INTO categories(id,user_id,name,type,color) VALUES
  ('c1000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Mercado','expense','#333');

SELECT set_config('planiflow.restoring','on',false);  -- montagem do estado sem gatilhos
INSERT INTO transactions(id,user_id,description,amount,date,type,status,category_id,account_id,to_account_id,is_fixed,is_provision,parent_transaction_id,linked_transaction_id) VALUES
  -- provisão (série fixa): principal e filha de dezembro já ABATIDA para -200
  ('f0000000-0000-0000-0000-00000000000f','aaaaaaaa-0000-0000-0000-0000000000a1','Mercado (provisão)',-300,'2026-11-05','expense','pending','c1000000-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000001',NULL,true,true,NULL,NULL),
  ('f1000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Mercado (provisão)',-200,'2026-12-05','expense','pending','c1000000-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000001',NULL,true,true,'f0000000-0000-0000-0000-00000000000f',NULL),
  -- despesa variável que já abateu a provisão
  ('e1000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Feira',-100,'2026-12-10','expense','completed','c1000000-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000001',NULL,false,false,NULL,NULL),
  -- par de transferência
  ('d1000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000a1','Para poupança',-100,'2026-12-11','transfer','completed',NULL,'a1000000-0000-0000-0000-000000000001','a2000000-0000-0000-0000-000000000002',false,false,NULL,NULL),
  ('d2000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000a1','De corrente',100,'2026-12-11','transfer','completed',NULL,'a2000000-0000-0000-0000-000000000002',NULL,false,false,NULL,'d1000000-0000-0000-0000-000000000001');
UPDATE transactions SET linked_transaction_id='d2000000-0000-0000-0000-000000000002' WHERE id='d1000000-0000-0000-0000-000000000001';
SELECT set_config('planiflow.restoring','',false);

-- Backup = exportação do estado acima (como o app gera)
CREATE TABLE _bk AS SELECT jsonb_build_object(
  'accounts', (SELECT jsonb_agg(to_jsonb(a)) FROM accounts a WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1'),
  'categories', (SELECT jsonb_agg(to_jsonb(c)) FROM categories c WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1'),
  'transactions', (SELECT jsonb_agg(to_jsonb(t)) FROM transactions t WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1'),
  'settings', jsonb_build_object('theme','dark','currency','USD','language','en-US'),
  'profile', jsonb_build_object('role','admin','is_active',true),
  'backupVersion','2.0') AS j;
GRANT SELECT ON _bk TO authenticated;

-- Estado ATUAL de A, diferente do backup (vai ser substituído)
INSERT INTO accounts(id,user_id,name,type,balance) VALUES
  ('a9000000-0000-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-0000000000a1','Conta nova','checking',55);
-- Dados de B (não podem ser tocados)
INSERT INTO accounts(id,user_id,name,type,balance) VALUES
  ('b1000000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-0000000000b2','Conta B','checking',777);

\echo '--- 1) sem login / anon não restauram'
DO $$ BEGIN
  PERFORM restore_user_backup('{"accounts":[{"id":"x","name":"n","type":"checking"}]}');
  RAISE EXCEPTION 'FALHA 1a: sem login restaurou';
EXCEPTION WHEN SQLSTATE '28000' THEN RAISE NOTICE 'OK 1a';
END $$;
DO $$ BEGIN
  IF has_function_privilege('anon','public.restore_user_backup(jsonb)','execute') THEN RAISE EXCEPTION 'FALHA 1b: anon pode executar'; END IF;
  RAISE NOTICE 'OK 1b';
END $$;

SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-0000000000a1","role":"authenticated"}',false);

\echo '--- 2) atomicidade: erro no ÚLTIMO item não muda nada'
DO $$
DECLARE bad jsonb;
BEGIN
  SELECT jsonb_set(j, '{transactions}', (j->'transactions') || jsonb_build_array(jsonb_build_object('id','zz','description','Ruim','amount',1,'date','2026-12-01','type','tipo_invalido','account_id','a1000000-0000-0000-0000-000000000001'))) INTO bad FROM _bk;
  BEGIN
    PERFORM restore_user_backup(bad);
    RAISE EXCEPTION 'FALHA 2a: backup inválido aceito';
  EXCEPTION WHEN invalid_text_representation THEN RAISE NOTICE 'OK 2a (rejeitado)';
  END;
  IF NOT EXISTS (SELECT 1 FROM accounts WHERE id='a9000000-0000-0000-0000-000000000009') THEN RAISE EXCEPTION 'FALHA 2b: dados atuais apagados'; END IF;
  RAISE NOTICE 'OK 2b (dados atuais intactos)';

  BEGIN
    PERFORM restore_user_backup(jsonb_build_object('accounts','[]'::jsonb,'transactions',jsonb_build_array(jsonb_build_object('id','t','description','Órfã','amount',1,'date','2026-12-01','type','expense','account_id','nao-existe'))));
    RAISE EXCEPTION 'FALHA 2c';
  EXCEPTION WHEN SQLSTATE '22023' THEN RAISE NOTICE 'OK 2c (transação sem conta no backup: %)', SQLERRM;
  END;
  BEGIN
    PERFORM restore_user_backup('{"accounts":[],"categories":[],"transactions":[]}');
    RAISE EXCEPTION 'FALHA 2d';
  EXCEPTION WHEN SQLSTATE '22023' THEN RAISE NOTICE 'OK 2d (backup vazio recusado)';
  END;
END $$;

\echo '--- 3) restauração'
DO $$
DECLARE r jsonb; v_corr uuid; v_poup uuid; v_cat uuid; v_out record; v_in record; v_par uuid;
BEGIN
  SELECT restore_user_backup(j) INTO r FROM _bk;
  IF r <> '{"accounts":2,"categories":1,"transactions":5,"settings":true}'::jsonb THEN RAISE EXCEPTION 'FALHA 3a: %', r; END IF;
  RAISE NOTICE 'OK 3a %', r;

  IF EXISTS (SELECT 1 FROM accounts WHERE id='a9000000-0000-0000-0000-000000000009') THEN RAISE EXCEPTION 'FALHA 3b: conta atual não foi substituída'; END IF;
  IF EXISTS (SELECT 1 FROM accounts WHERE id='a1000000-0000-0000-0000-000000000001') THEN RAISE EXCEPTION 'FALHA 3c: ID antigo reaproveitado'; END IF;
  SELECT id INTO v_corr FROM accounts WHERE name='Corrente' AND balance=900 AND limit_amount=100000 AND color='#111';
  SELECT id INTO v_poup FROM accounts WHERE name='Poupança' AND balance=100;
  SELECT id INTO v_cat FROM categories WHERE name='Mercado';
  IF v_corr IS NULL OR v_poup IS NULL OR v_cat IS NULL THEN RAISE EXCEPTION 'FALHA 3d: contas/categoria/saldos não restaurados'; END IF;
  RAISE NOTICE 'OK 3b-3d (substituído, IDs novos, saldos e limite fiéis)';

  -- provisão NÃO abatida de novo (continua -200)
  IF (SELECT amount FROM transactions WHERE description='Mercado (provisão)' AND date='2026-12-05') <> -200 THEN
    RAISE EXCEPTION 'FALHA 3e: provisão abatida de novo (%)', (SELECT amount FROM transactions WHERE description='Mercado (provisão)' AND date='2026-12-05');
  END IF;
  RAISE NOTICE 'OK 3e (provisão intacta)';

  -- referências remapeadas
  SELECT id INTO v_par FROM transactions WHERE description='Mercado (provisão)' AND date='2026-11-05';
  IF (SELECT parent_transaction_id FROM transactions WHERE description='Mercado (provisão)' AND date='2026-12-05') IS DISTINCT FROM v_par THEN RAISE EXCEPTION 'FALHA 3f: série'; END IF;
  IF (SELECT category_id FROM transactions WHERE description='Feira') IS DISTINCT FROM v_cat THEN RAISE EXCEPTION 'FALHA 3g: categoria'; END IF;
  SELECT * INTO v_out FROM transactions WHERE description='Para poupança';
  SELECT * INTO v_in FROM transactions WHERE description='De corrente';
  IF v_out.account_id <> v_corr OR v_out.to_account_id <> v_poup OR v_out.linked_transaction_id <> v_in.id OR v_in.linked_transaction_id <> v_out.id OR v_in.account_id <> v_poup THEN
    RAISE EXCEPTION 'FALHA 3h: par de transferência';
  END IF;
  RAISE NOTICE 'OK 3f-3h (série, categoria e transferência remapeadas)';

  IF (SELECT theme||currency||language FROM user_settings WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1') <> 'darkUSDen-US' THEN RAISE EXCEPTION 'FALHA 3i: configurações'; END IF;
  RAISE NOTICE 'OK 3i (configurações)';
  IF current_setting('planiflow.restoring', true) = 'on' THEN NULL; END IF;
END $$;

\echo '--- 4) restaurar de novo (sem colisão) e B intacto'
DO $$
DECLARE r jsonb;
BEGIN
  SELECT restore_user_backup(j) INTO r FROM _bk;
  IF (SELECT count(*) FROM accounts) <> 2 THEN RAISE EXCEPTION 'FALHA 4a: duplicou'; END IF;   -- RLS: só as de A
  RAISE NOTICE 'OK 4a';
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT balance FROM accounts WHERE id='b1000000-0000-0000-0000-000000000001') <> 777 THEN RAISE EXCEPTION 'FALHA 4b: B alterado'; END IF;
  IF EXISTS (SELECT 1 FROM user_roles WHERE role::text='admin' AND user_id='aaaaaaaa-0000-0000-0000-0000000000a1') THEN RAISE EXCEPTION 'FALHA 4c: papel de admin vindo do backup'; END IF;
  RAISE NOTICE 'OK 4b/4c (B intacto, perfil não restaurado)';
END $$;

\echo '--- 5) backup de A restaurado na conta B (mesmos IDs no arquivo)'
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"bbbbbbbb-0000-0000-0000-0000000000b2","role":"authenticated"}',false);
DO $$
DECLARE r jsonb;
BEGIN
  SELECT restore_user_backup(j) INTO r FROM _bk;
  IF (r->>'transactions')::int <> 5 THEN RAISE EXCEPTION 'FALHA 5a: %', r; END IF;
  RAISE NOTICE 'OK 5a';
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT count(*) FROM accounts WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1') <> 2 THEN RAISE EXCEPTION 'FALHA 5b: A afetado'; END IF;
  IF (SELECT count(*) FROM transactions WHERE user_id='bbbbbbbb-0000-0000-0000-0000000000b2') <> 5 THEN RAISE EXCEPTION 'FALHA 5c'; END IF;
  RAISE NOTICE 'OK 5b/5c (A intacto, B com os dados do backup)';
END $$;

\echo '--- 6) fora da restauração o abatimento de provisão continua'
DO $$
DECLARE v_acc uuid; v_cat uuid;
BEGIN
  SELECT id INTO v_acc FROM accounts WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1' AND name='Corrente';
  SELECT id INTO v_cat FROM categories WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1';
  INSERT INTO transactions(user_id,description,amount,date,type,status,category_id,account_id)
  VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','Padaria',-50,'2026-12-20','expense','completed',v_cat,v_acc);
  IF (SELECT amount FROM transactions WHERE user_id='aaaaaaaa-0000-0000-0000-0000000000a1' AND description='Mercado (provisão)' AND date='2026-12-05') <> -150 THEN
    RAISE EXCEPTION 'FALHA 6: gatilho de provisão desligado fora da restauração';
  END IF;
  RAISE NOTICE 'OK 6';
END $$;

\echo 'TODOS OS TESTES PASSARAM'
