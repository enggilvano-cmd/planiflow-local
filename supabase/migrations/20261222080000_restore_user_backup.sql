-- =============================================================================
-- Restauração de backup ATÔMICA no servidor (auditoria, item 23 / SettingsPage)
--
-- Antes (no app, tabela por tabela, sem transação):
--   1. APAGAVA todos os dados do usuário e SÓ DEPOIS tentava inserir o backup;
--      qualquer falha no meio (backup de outra conta, conexão, arquivo editado)
--      deixava o usuário sem os dados antigos e com o backup pela metade;
--   2. erros na limpeza eram engolidos (importava por cima do que sobrou);
--   3. reinserir despesas disparava o abatimento de provisão DE NOVO (as
--      provisões do backup já estão abatidas) -> provisões com valor errado;
--   4. tentava INSERIR perfil/configurações já existentes: falhava em silêncio
--      e mostrava "Importação concluída com sucesso".
--
-- Agora: restore_user_backup(p_backup) faz tudo numa transação. Valida, apaga e
-- insere; QUALQUER erro desfaz tudo e os dados atuais ficam intactos.
--   - Novos IDs para contas, categorias e transações (backup de outra conta ou
--     restaurado duas vezes não colide), com todas as referências remapeadas.
--   - Saldo das contas restaurado como está no backup (restauração fiel).
--   - Configurações (moeda, tema, idioma, notificações, auto backup) atualizadas.
--   - NÃO restaura: perfil (papel/ativo/trial são de segurança), assinaturas
--     push (presas ao aparelho), agendamentos e preferências de notificação
--     (ficam os atuais).
--   - Gatilhos de provisão e de exclusão de transferência ignoram as linhas da
--     restauração (marca planiflow.restoring, válida só nesta transação).
-- Idempotente.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- Gatilhos: ignorar durante a restauração
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  fn text;
  v_def text;
  v_guard constant text := E'BEGIN\n  -- Restauração de backup (restore_user_backup): linhas já vêm consistentes\n  IF current_setting(''planiflow.restoring'', true) = ''on'' THEN\n    IF TG_OP = ''DELETE'' THEN RETURN OLD; ELSE RETURN NEW; END IF;\n  END IF;\n';
BEGIN
  FOREACH fn IN ARRAY ARRAY['public.handle_provision_deduction()', 'public.handle_transfer_delete()'] LOOP
    IF to_regprocedure(fn) IS NULL THEN
      RAISE EXCEPTION '% não encontrada - migração abortada', fn;
    END IF;
    v_def := pg_get_functiondef(to_regprocedure(fn));
    IF position('planiflow.restoring' IN v_def) = 0 THEN
      -- O corpo pode ter quebras de linha \n ou \r\n (funções criadas pelo editor SQL no Windows)
      IF v_def !~ E'\nBEGIN\r?\n' THEN
        RAISE EXCEPTION '% com corpo inesperado - migração abortada', fn;
      END IF;
      -- Só a 1ª ocorrência (o BEGIN do corpo, logo após o DECLARE)
      v_def := regexp_replace(v_def, E'\nBEGIN\r?\n', E'\n' || v_guard);
      EXECUTE v_def;
    END IF;
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- Restauração
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.restore_user_backup(p_backup jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_user         uuid := auth.uid();
  v_accounts     jsonb := coalesce(p_backup->'accounts', '[]'::jsonb);
  v_categories   jsonb := coalesce(p_backup->'categories', '[]'::jsonb);
  v_transactions jsonb := coalesce(p_backup->'transactions', '[]'::jsonb);
  v_settings     jsonb := p_backup->'settings';
  v_bad          text;
  n_acc int; n_cat int; n_tx int;
  v_settings_ok  boolean := false;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;

  -- ---- validação (nada foi alterado ainda) ----
  IF jsonb_typeof(p_backup) IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_accounts) <> 'array'
     OR jsonb_typeof(v_categories) <> 'array'
     OR jsonb_typeof(v_transactions) <> 'array' THEN
    RAISE EXCEPTION 'Backup inválido: contas, categorias e transações devem ser listas' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(v_accounts) + jsonb_array_length(v_categories) + jsonb_array_length(v_transactions) = 0 THEN
    RAISE EXCEPTION 'O backup não tem contas, categorias nem transações' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(v_accounts) > 1000 OR jsonb_array_length(v_categories) > 5000
     OR jsonb_array_length(v_transactions) > 200000 THEN
    RAISE EXCEPTION 'Backup grande demais para restaurar' USING ERRCODE = '22023';
  END IF;

  PERFORM set_config('planiflow.restoring', 'on', true);

  -- ID antigo -> novo
  DROP TABLE IF EXISTS _rb_acc, _rb_cat, _rb_tx;
  CREATE TEMP TABLE _rb_acc ON COMMIT DROP AS
    SELECT e->>'id' AS old_id, gen_random_uuid() AS new_id, e AS j FROM jsonb_array_elements(v_accounts) e;
  CREATE TEMP TABLE _rb_cat ON COMMIT DROP AS
    SELECT e->>'id' AS old_id, gen_random_uuid() AS new_id, e AS j FROM jsonb_array_elements(v_categories) e;
  CREATE TEMP TABLE _rb_tx ON COMMIT DROP AS
    SELECT e->>'id' AS old_id, gen_random_uuid() AS new_id, e AS j FROM jsonb_array_elements(v_transactions) e;
  -- Buscas antigo->novo por linha: sem índice seria quadrático em milhares de transações
  CREATE INDEX ON _rb_acc (old_id);
  CREATE INDEX ON _rb_cat (old_id);
  CREATE INDEX ON _rb_tx (old_id);
  ANALYZE _rb_acc; ANALYZE _rb_cat; ANALYZE _rb_tx;

  SELECT t.j->>'description' INTO v_bad FROM _rb_tx t
  WHERE NOT EXISTS (SELECT 1 FROM _rb_acc a WHERE a.old_id = t.j->>'account_id') LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Backup inválido: a transação "%" aponta para uma conta que não está no backup', v_bad USING ERRCODE = '22023';
  END IF;

  -- ---- limpeza dos dados atuais ----
  DELETE FROM account_locks WHERE account_id IN (SELECT id FROM accounts WHERE user_id = v_user);
  DELETE FROM transactions WHERE user_id = v_user;
  DELETE FROM accounts WHERE user_id = v_user;
  DELETE FROM categories WHERE user_id = v_user;

  -- ---- inserção ----
  INSERT INTO accounts (id, user_id, name, type, balance, limit_amount, due_date, closing_date, color, ignored, created_at, updated_at)
  SELECT a.new_id, v_user,
         a.j->>'name',
         (a.j->>'type')::account_type,
         coalesce((a.j->>'balance')::numeric, 0),
         (a.j->>'limit_amount')::numeric,
         (a.j->>'due_date')::int,
         (a.j->>'closing_date')::int,
         coalesce(a.j->>'color', '#6b7280'),
         coalesce((a.j->>'ignored')::boolean, false),
         coalesce((a.j->>'created_at')::timestamptz, now()),
         now()
  FROM _rb_acc a;
  GET DIAGNOSTICS n_acc = ROW_COUNT;

  INSERT INTO categories (id, user_id, name, type, color, created_at, updated_at)
  SELECT c.new_id, v_user,
         c.j->>'name',
         (c.j->>'type')::category_type,
         coalesce(c.j->>'color', '#6b7280'),
         coalesce((c.j->>'created_at')::timestamptz, now()),
         now()
  FROM _rb_cat c;
  GET DIAGNOSTICS n_cat = ROW_COUNT;

  -- Referências entre transações (série fixa, parcelas, par de transferência)
  -- vão no MESMO comando: chaves estrangeiras são conferidas no fim do comando,
  -- então uma linha pode apontar para outra inserida junto (inclusive o par de
  -- transferência, que aponta um para o outro). Sem segundo passo de UPDATE.
  INSERT INTO transactions (
    id, user_id, description, amount, date, type, status, category_id, account_id, to_account_id,
    installments, current_installment, is_recurring, recurrence_type, recurrence_end_date,
    invoice_month, invoice_month_overridden, is_fixed, is_provision, reconciled, bank_reference,
    parent_transaction_id, linked_transaction_id,
    created_at, updated_at)
  SELECT t.new_id, v_user,
         t.j->>'description',
         (t.j->>'amount')::numeric,
         (t.j->>'date')::date,
         (t.j->>'type')::transaction_type,
         coalesce((t.j->>'status')::transaction_status, 'completed'),
         (SELECT c.new_id FROM _rb_cat c WHERE c.old_id = t.j->>'category_id'),
         (SELECT a.new_id FROM _rb_acc a WHERE a.old_id = t.j->>'account_id'),
         (SELECT a.new_id FROM _rb_acc a WHERE a.old_id = t.j->>'to_account_id'),
         (t.j->>'installments')::int,
         (t.j->>'current_installment')::int,
         coalesce((t.j->>'is_recurring')::boolean, false),
         (t.j->>'recurrence_type')::recurrence_type,
         (t.j->>'recurrence_end_date')::date,
         t.j->>'invoice_month',
         coalesce((t.j->>'invoice_month_overridden')::boolean, false),
         coalesce((t.j->>'is_fixed')::boolean, false),
         coalesce((t.j->>'is_provision')::boolean, false),
         coalesce((t.j->>'reconciled')::boolean, false),
         t.j->>'bank_reference',
         (SELECT p.new_id FROM _rb_tx p WHERE p.old_id = t.j->>'parent_transaction_id'),
         (SELECT l.new_id FROM _rb_tx l WHERE l.old_id = t.j->>'linked_transaction_id'),
         coalesce((t.j->>'created_at')::timestamptz, now()),
         now()
  FROM _rb_tx t;
  GET DIAGNOSTICS n_tx = ROW_COUNT;

  -- ---- configurações (só preferências) ----
  IF jsonb_typeof(v_settings) = 'object' AND v_settings <> '{}'::jsonb THEN
    UPDATE user_settings SET
      currency      = coalesce(v_settings->>'currency', currency),
      theme         = coalesce(v_settings->>'theme', theme),
      language      = coalesce(v_settings->>'language', language),
      notifications = coalesce((v_settings->>'notifications')::boolean, notifications),
      auto_backup   = coalesce((v_settings->>'auto_backup')::boolean, auto_backup),
      updated_at    = now()
    WHERE user_id = v_user;
    v_settings_ok := FOUND;
  END IF;

  RETURN jsonb_build_object(
    'accounts', n_acc, 'categories', n_cat, 'transactions', n_tx, 'settings', v_settings_ok
  );
END;
$$;

COMMENT ON FUNCTION public.restore_user_backup(jsonb) IS
  'Restaura um backup do próprio usuário numa transação: valida, apaga e insere (novos IDs); qualquer erro desfaz tudo.';

REVOKE ALL ON FUNCTION public.restore_user_backup(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_user_backup(jsonb) TO authenticated;

COMMIT;
