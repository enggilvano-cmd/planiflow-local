-- =============================================================================
-- Integridade entre usuários (auditoria 2026-12-21, item 9)
--
-- Problema: as políticas de RLS conferem só `user_id = auth.uid()` na própria
-- linha. Nada impedia uma transação de apontar para a conta, a categoria ou o
-- lançamento de OUTRO usuário (as FKs simples só exigem que o ID exista). Como
-- o recálculo de saldo soma por account_id, isso podia afetar saldo de terceiros.
--
-- Solução: FKs compostas (coluna, user_id) -> (id, user_id). O banco passa a
-- recusar qualquer referência a registro de outro dono, venha de onde vier
-- (app, RPC, Edge Function, SQL direto).
--
-- - Mesmo comportamento de exclusão das FKs atuais (CASCADE / SET NULL / RESTRICT).
--   SET NULL usa a lista de colunas (PG 15+) para não tentar anular user_id.
-- - MATCH SIMPLE (padrão): referência opcional nula não é verificada.
-- - NOT VALID + VALIDATE: a validação não bloqueia gravações.
-- - As FKs simples existentes são mantidas (rollback trivial: DROP das novas).
--
-- Verificado no servidor antes (2026-12-22): 0 referências cruzadas; nenhuma
-- linha sem dono; PostgreSQL 17.6.
-- Idempotente: pode ser executada mais de uma vez.
-- =============================================================================

BEGIN;

DO $$
BEGIN
  IF current_setting('server_version_num')::int < 150000 THEN
    RAISE EXCEPTION 'Requer PostgreSQL 15+ (ON DELETE SET NULL (coluna)) - migração abortada';
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 1. Chaves (id, user_id) referenciáveis
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('accounts',          'accounts_id_user_id_key'),
      ('categories',        'categories_id_user_id_key'),
      ('transactions',      'transactions_id_user_id_key'),
      ('chart_of_accounts', 'chart_of_accounts_id_user_id_key')
    ) AS t(tbl, con)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = r.con) THEN
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I UNIQUE (id, user_id)', r.tbl, r.con);
    END IF;
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 2. FKs compostas (criadas NOT VALID)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('transactions',      'transactions_account_same_user_fkey',     'account_id',            'accounts',          'CASCADE'),
      ('transactions',      'transactions_to_account_same_user_fkey',  'to_account_id',         'accounts',          'SET NULL (to_account_id)'),
      ('transactions',      'transactions_category_same_user_fkey',    'category_id',           'categories',        'SET NULL (category_id)'),
      ('transactions',      'transactions_parent_same_user_fkey',      'parent_transaction_id', 'transactions',      'SET NULL (parent_transaction_id)'),
      ('transactions',      'transactions_linked_same_user_fkey',      'linked_transaction_id', 'transactions',      'SET NULL (linked_transaction_id)'),
      ('journal_entries',   'journal_entries_account_same_user_fkey',  'account_id',            'chart_of_accounts', 'RESTRICT'),
      ('journal_entries',   'journal_entries_tx_same_user_fkey',       'transaction_id',        'transactions',      'CASCADE'),
      ('chart_of_accounts', 'chart_of_accounts_parent_same_user_fkey', 'parent_id',             'chart_of_accounts', 'SET NULL (parent_id)')
    ) AS t(tbl, con, col, ref, on_delete)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = r.con) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I, user_id) REFERENCES public.%I (id, user_id) ON DELETE %s NOT VALID',
        r.tbl, r.con, r.col, r.ref, r.on_delete);
    END IF;
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Validação dos dados existentes (falha aqui = há referência cruzada)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT conrelid::regclass AS tbl, conname
    FROM pg_constraint
    WHERE conname LIKE '%\_same\_user\_fkey' AND NOT convalidated
  LOOP
    EXECUTE format('ALTER TABLE %s VALIDATE CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;
END $$;

COMMIT;
