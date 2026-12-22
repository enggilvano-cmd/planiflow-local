-- =============================================================================
-- Testes de autorização e anti-duplicata (auditoria 2026-12-21)
--
-- Rodar num banco DESCARTÁVEL com o schema + as migrações 20261221200000 e
-- 20261221200100 aplicadas. Nunca em produção (insere usuários/contas de teste).
--
-- Exemplo com Docker (Postgres puro + stubs de auth):
--   docker run -d --name pf-test -e POSTGRES_PASSWORD=test postgres:15-alpine
--   psql -f supabase/tests/auth_stubs.sql
--   psql -f supabase/migrations/20260213182037_remote_schema.sql
--   psql -f supabase/migrations/20261221200000_security_hardening.sql
--   psql -f supabase/migrations/20261221200100_prevent_duplicate_children.sql
--   psql -f supabase/tests/security_hardening_test.sql
--
-- Resultado esperado está anotado em cada bloco.
-- =============================================================================
\set ON_ERROR_STOP 0
\set A '''aaaaaaaa-0000-0000-0000-000000000001'''
\set B '''bbbbbbbb-0000-0000-0000-000000000002'''
-- dados: usuários A e B, conta de B (cadastro via gatilho, sem JWT = como o GoTrue faz)
INSERT INTO auth.users(id,email) VALUES (:A,'a@x'),(:B,'b@x');
INSERT INTO accounts(id,user_id,name,type,balance) VALUES ('cccccccc-0000-0000-0000-00000000000b',:B,'Conta B','checking',100);
SELECT 'cadastro via gatilho ok: perfis=' || count(*) FROM profiles;

\echo '--- 1) ANON tenta criar lançamento na conta de B  [esperado: permission denied]'
SET ROLE anon; SELECT set_config('request.jwt.claims','{"role":"anon"}',false);
SELECT * FROM atomic_create_transaction(:B,'x',1,'2026-01-01','expense',null,'cccccccc-0000-0000-0000-00000000000b','completed');
RESET ROLE;

\echo '--- 2) Usuário A tenta criar na conta de B  [esperado: Unauthorized access]'
SET ROLE authenticated; SELECT set_config('request.jwt.claims','{"role":"authenticated","sub":"aaaaaaaa-0000-0000-0000-000000000001"}',false);
SELECT * FROM atomic_create_transaction(:B,'x',1,'2026-01-01','expense',null,'cccccccc-0000-0000-0000-00000000000b','completed');
\echo '--- 2b) Usuário A recalcula saldo da conta de B  [esperado: Unauthorized access to account]'
SELECT * FROM recalculate_account_balance('cccccccc-0000-0000-0000-00000000000b');
\echo '--- 2c) Usuário A lê debug_logs  [esperado: permission denied]'
SELECT count(*) FROM debug_logs;
RESET ROLE;

\echo '--- 3) Usuário B cria na própria conta  [esperado: success = t]'
SET ROLE authenticated; SELECT set_config('request.jwt.claims','{"role":"authenticated","sub":"bbbbbbbb-0000-0000-0000-000000000002"}',false);
SELECT success, new_balance, error_message FROM atomic_create_transaction(:B,'compra',10,'2026-01-01','expense',null,'cccccccc-0000-0000-0000-00000000000b','completed');
SELECT new_balance, success FROM recalculate_account_balance('cccccccc-0000-0000-0000-00000000000b');
RESET ROLE;

\echo '--- 4) Sistema (service_role) cria para B  [esperado: success = t]'
SET ROLE service_role; SELECT set_config('request.jwt.claims','{"role":"service_role"}',false);
SELECT success, new_balance, error_message FROM atomic_create_transaction(:B,'cron',5,'2026-01-02','expense',null,'cccccccc-0000-0000-0000-00000000000b','completed');
RESET ROLE;

\set B '''bbbbbbbb-0000-0000-0000-000000000002'''
\set ACC '''cccccccc-0000-0000-0000-00000000000b'''
INSERT INTO transactions(id,user_id,description,amount,date,type,account_id,status,is_fixed) VALUES ('dddddddd-0000-0000-0000-000000000001',:B,'Aluguel',-100,'2026-01-05','expense',:ACC,'pending',true);
\echo '--- filho de 2027-03 (1a vez: ok)'
INSERT INTO transactions(user_id,description,amount,date,type,account_id,status,parent_transaction_id) VALUES (:B,'Aluguel',-100,'2027-03-05','expense',:ACC,'pending','dddddddd-0000-0000-0000-000000000001');
\echo '--- mesmo filho de novo (deve FALHAR)'
INSERT INTO transactions(user_id,description,amount,date,type,account_id,status,parent_transaction_id) VALUES (:B,'Aluguel',-100,'2027-03-05','expense',:ACC,'pending','dddddddd-0000-0000-0000-000000000001');
\echo '--- parcelas 1/3 e 2/3 com mesma data, faturas diferentes (deve funcionar)'
INSERT INTO transactions(user_id,description,amount,date,type,account_id,status,parent_transaction_id,current_installment,installments,invoice_month) VALUES
 (:B,'TV',-50,'2027-01-10','expense',:ACC,'pending','dddddddd-0000-0000-0000-000000000001',1,3,'2027-01'),
 (:B,'TV',-50,'2027-01-10','expense',:ACC,'pending','dddddddd-0000-0000-0000-000000000001',2,3,'2027-02');
