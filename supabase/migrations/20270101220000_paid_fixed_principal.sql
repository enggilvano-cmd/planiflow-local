-- =============================================================================
-- Planejamento: séries cuja principal já está paga
--
-- A principal de uma série fixa é só o modelo (pendente, fora de Lançamentos).
-- Séries antigas/importadas têm a principal CONCLUÍDA, ou seja, um pagamento
-- real no lugar do modelo:
--   * editar não alterava nada e respondia sucesso;
--   * excluir a série apagava o pagamento e mudava o saldo.
-- Agora, ao editar ou excluir, o pagamento vira um lançamento comum (mesmos
-- valor, data, conta e status) e a principal passa a ser o modelo pendente,
-- com o mesmo id (edições na fila offline continuam valendo).
--
-- Só cria/recria funções; não altera lançamentos. Idempotente.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.detach_paid_principal(p_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_new uuid := gen_random_uuid();
BEGIN
  INSERT INTO transactions
  SELECT (jsonb_populate_record(t, jsonb_build_object('id', v_new, 'is_fixed', false, 'updated_at', now()))).*
  FROM transactions t
  WHERE t.id = p_id AND t.is_fixed AND t.parent_transaction_id IS NULL AND t.status = 'completed';
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- O que aponta para o pagamento segue com ele
  UPDATE journal_entries SET transaction_id = v_new WHERE transaction_id = p_id;
  UPDATE transactions SET linked_transaction_id = v_new WHERE linked_transaction_id = p_id;

  UPDATE transactions
  SET status = 'pending', linked_transaction_id = NULL,
      reconciled = false, reconciled_at = NULL, reconciled_by = NULL,
      bank_reference = NULL, bank_import_id = NULL
  WHERE id = p_id;

  RETURN v_new;
END;
$$;
REVOKE ALL ON FUNCTION public.detach_paid_principal(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.atomic_edit_fixed_series(p_user_id uuid, p_parent_id uuid, p_updates jsonb)
RETURNS TABLE(success boolean, updated_count integer, error_message text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
#variable_conflict use_column
DECLARE
  v_updates     jsonb := coalesce(p_updates, '{}'::jsonb);
  v_parent      record;
  r             record;
  v_row_updates jsonb;
  v_res         record;
  v_new_day     integer;
  v_provision   boolean;
  v_full        numeric;  -- valor cheio do mês (sem o desconto do já gasto)
  v_this_month  date := date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_count       integer := 0;
BEGIN
  PERFORM public.assert_user_access(p_user_id);

  -- Normalizações iguais às da Edge Function atomic-edit-transaction
  IF jsonb_typeof(v_updates->'invoice_month') = 'null' THEN
    v_updates := v_updates - 'invoice_month';
  END IF;
  IF v_updates ? 'amount' THEN
    v_updates := jsonb_set(v_updates, '{amount}', to_jsonb(abs((v_updates->>'amount')::numeric)));
  END IF;

  -- Dia do vencimento: day_of_month (1 a 31) ou, em versões antigas do app, o
  -- dia de "date" — lido como texto, porque elas podem enviar "2027-02-31".
  v_new_day := coalesce((v_updates->>'day_of_month')::int, split_part(left(v_updates->>'date', 10), '-', 3)::int);
  IF v_new_day NOT BETWEEN 1 AND 31 THEN
    RETURN QUERY SELECT false, 0, 'Dia do vencimento inválido'::text;
    RETURN;
  END IF;
  v_provision := (v_updates->>'is_provision')::boolean;

  -- Só campos de edição da série. `status` fica de fora de propósito: marcar a
  -- série inteira como concluída não é uma edição de fixa.
  SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb) INTO v_updates
  FROM jsonb_each(v_updates)
  WHERE key IN ('description', 'amount', 'type', 'category_id', 'account_id',
                'invoice_month', 'invoice_month_overridden');

  IF v_updates = '{}'::jsonb AND v_new_day IS NULL AND v_provision IS NULL THEN
    RETURN QUERY SELECT false, 0, 'Nenhum campo para atualizar'::text;
    RETURN;
  END IF;

  -- Trava a principal: duas edições simultâneas da mesma série se serializam
  SELECT t.id, t.user_id, t.is_fixed, t.parent_transaction_id, t.category_id, t.status
  INTO v_parent
  FROM transactions t
  WHERE t.id = p_parent_id
  FOR UPDATE;

  IF NOT FOUND OR v_parent.user_id IS DISTINCT FROM p_user_id THEN
    RETURN QUERY SELECT false, 0, 'Transação fixa não encontrada'::text;
    RETURN;
  END IF;
  IF v_parent.parent_transaction_id IS NOT NULL OR NOT coalesce(v_parent.is_fixed, false) THEN
    RETURN QUERY SELECT false, 0, 'Não é a transação principal de uma série fixa'::text;
    RETURN;
  END IF;
  IF v_provision AND coalesce(v_updates->>'category_id', v_parent.category_id::text) IS NULL THEN
    RETURN QUERY SELECT false, 0, 'Categoria é obrigatória para valores previstos'::text;
    RETURN;
  END IF;

  -- Principal já paga: sem isto nenhuma linha era pendente, nada mudava e a
  -- função devolvia sucesso (a tela voltava ao valor antigo).
  IF v_parent.status = 'completed' THEN
    PERFORM public.detach_paid_principal(p_parent_id);
  END IF;

  FOR r IN
    SELECT t.id, t.date, t.amount, t.is_provision, (t.id = p_parent_id) AS is_parent
    FROM transactions t
    WHERE (t.id = p_parent_id OR t.parent_transaction_id = p_parent_id)
      AND t.user_id = p_user_id
      AND t.status = 'pending'
    ORDER BY t.date, t.id
    FOR UPDATE
  LOOP
    v_full := r.amount + CASE WHEN r.is_parent THEN 0 ELSE public.provision_spent(r.id) END;

    v_row_updates := v_updates;
    IF v_new_day IS NOT NULL THEN
      v_row_updates := v_row_updates || jsonb_build_object('date', public.series_date(r.date, 0, v_new_day)::text);
    END IF;

    IF v_row_updates <> '{}'::jsonb THEN
      SELECT * INTO v_res
      FROM public.atomic_update_transaction(p_user_id, r.id, v_row_updates, 'current');

      IF NOT coalesce(v_res.success, false) THEN
        RAISE EXCEPTION 'Lançamento de % não pôde ser editado: %', to_char(r.date, 'DD/MM/YYYY'),
          CASE v_res.error_message WHEN 'Period is locked' THEN 'o período está fechado'
               ELSE coalesce(v_res.error_message, 'erro desconhecido') END;
      END IF;
    END IF;

    -- Ligar "valor previsto" não vale para meses anteriores: a limpeza diária
    -- apagaria uma conta atrasada ainda não paga.
    IF v_provision IS NOT NULL AND v_provision IS DISTINCT FROM coalesce(r.is_provision, false)
       AND (NOT v_provision OR r.is_parent OR r.date >= v_this_month) THEN
      UPDATE transactions SET is_provision = v_provision, updated_at = now() WHERE id = r.id;
    END IF;

    -- Previstos: o valor novo é o do planejamento; o que já foi gasto no mês
    -- continua descontado. (Antes a edição apagava o desconto.)
    IF NOT r.is_parent THEN
      UPDATE transactions t
      SET amount = round(x.v, 2)
      FROM (
        SELECT CASE
                 WHEN v_updates ? 'amount' THEN
                   CASE WHEN c.type = 'income' THEN 1 ELSE -1 END * (v_updates->>'amount')::numeric
                 ELSE CASE WHEN c.type::text = v_updates->>'type' THEN
                   CASE WHEN c.type = 'income' THEN 1 ELSE -1 END * abs(v_full) ELSE v_full END
               END - public.provision_spent(c.id) AS v
        FROM transactions c WHERE c.id = r.id
      ) x
      WHERE t.id = r.id AND t.amount IS DISTINCT FROM round(x.v, 2);
    END IF;

    v_count := v_count + 1;
  END LOOP;

  RETURN QUERY SELECT true, v_count, NULL::text;

EXCEPTION WHEN OTHERS THEN
  -- O bloco inteiro é desfeito (nenhum mês fica com valor novo)
  RETURN QUERY SELECT false, 0, SQLERRM::text;
END;
$$;

CREATE OR REPLACE FUNCTION public.atomic_delete_transaction(p_user_id uuid, p_transaction_id uuid, p_scope text DEFAULT 'current'::text)
 RETURNS TABLE(success boolean, deleted_count integer, message text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_deleted_count INTEGER := 0;
  v_temp_count INTEGER := 0;
  v_transaction_user_id UUID;
  v_transaction_date DATE;
  v_parent_id UUID;
  v_real_parent_id UUID;
  v_account_id UUID;
  v_affected_accounts UUID[];
  v_acc UUID;
  v_linked_transaction_id UUID;
  v_to_account_id UUID;
  v_reverse_linked_id UUID;
  v_is_fixed BOOLEAN;
  v_transaction_status TEXT;
  v_completed_children_count INTEGER := 0;
  v_pending_children_count INTEGER := 0;
  v_remaining_children_count INTEGER := 0;
  v_parent_is_fixed BOOLEAN;
  v_current_installment INTEGER;
  v_installments INTEGER;
  v_is_installment BOOLEAN;
  v_new_parent UUID;
BEGIN
  -- Validar acesso do usuário
  IF NOT validate_user_access(p_user_id) THEN
    RETURN QUERY SELECT false, 0, 'Unauthorized access'::TEXT;
    RETURN;
  END IF;

  -- ✅ BUG FIX #4: Usar FOR UPDATE para travar a transação e prevenir race conditions
  -- Isso garante que nenhuma outra operação concorrente modifique esta transação
  -- enquanto estamos processando a exclusão
  SELECT user_id, date, parent_transaction_id, account_id, 
         linked_transaction_id, to_account_id, status, is_fixed,
         current_installment, installments
  INTO v_transaction_user_id, v_transaction_date, v_real_parent_id, v_account_id, 
       v_linked_transaction_id, v_to_account_id, v_transaction_status, v_is_fixed,
       v_current_installment, v_installments
  FROM transactions
  WHERE id = p_transaction_id
  FOR UPDATE; -- Lock exclusivo na transação alvo

  IF v_transaction_user_id IS NULL THEN
    RETURN QUERY SELECT false, 0, 'Transaction not found'::TEXT;
    RETURN;
  END IF;

  IF v_transaction_user_id != p_user_id THEN
    RETURN QUERY SELECT false, 0, 'Transaction does not belong to user'::TEXT;
    RETURN;
  END IF;

  -- Compra parcelada (não fixa): a parcela 1 é a "mãe" e todas apontam para ela
  -- (inclusive ela mesma). Status não importa: parcelas de cartão já nascem concluídas.
  v_is_installment := v_current_installment IS NOT NULL
    AND COALESCE(v_installments, 0) > 1
    AND COALESCE(v_is_fixed, false) = false;

  -- Excluir a série com a principal já paga: o pagamento fica (como os demais
  -- concluídos); antes era apagado junto e mudava o saldo.
  IF p_scope = 'all' AND v_is_fixed AND v_real_parent_id IS NULL AND v_transaction_status = 'completed' THEN
    PERFORM public.detach_paid_principal(p_transaction_id);
    v_transaction_status := 'pending';
  END IF;

  -- =====================================
  -- SCOPE: CURRENT - Deletar apenas a transação especificada
  -- =====================================
  IF p_scope = 'current' THEN
    -- Apagar a parcela mãe soltava as outras (FK ON DELETE SET NULL) e a série
    -- deixava de existir: a próxima parcela passa a ser a mãe.
    IF v_is_installment THEN
      SELECT id INTO v_new_parent
      FROM transactions
      WHERE parent_transaction_id = p_transaction_id AND id <> p_transaction_id AND user_id = p_user_id
      ORDER BY current_installment, date, id
      LIMIT 1;
      IF v_new_parent IS NOT NULL THEN
        UPDATE transactions SET parent_transaction_id = v_new_parent
        WHERE parent_transaction_id = p_transaction_id AND id <> p_transaction_id AND user_id = p_user_id;
      END IF;
    END IF;

    -- Handle linked transfers
    IF v_linked_transaction_id IS NOT NULL THEN
      v_reverse_linked_id := v_linked_transaction_id;
    ELSIF v_to_account_id IS NOT NULL THEN
      -- ✅ BUG FIX #4: Lock na transação vinculada também
      SELECT id INTO v_reverse_linked_id
      FROM transactions
      WHERE linked_transaction_id = p_transaction_id AND user_id = p_user_id
      FOR UPDATE -- Lock exclusivo na transação vinculada
      LIMIT 1;
    END IF;
    
    -- Deletar transação
    DELETE FROM transactions 
    WHERE id = p_transaction_id AND user_id = p_user_id;
    GET DIAGNOSTICS v_deleted_count = ROW_COUNT;
    
    -- Deletar linked transaction se existir
    IF v_reverse_linked_id IS NOT NULL THEN
      DELETE FROM transactions
      WHERE id = v_reverse_linked_id AND user_id = p_user_id;
      GET DIAGNOSTICS v_temp_count = ROW_COUNT;
      v_deleted_count := v_deleted_count + v_temp_count;
    END IF;
    
    PERFORM recalculate_account_balance(v_account_id);
    IF v_to_account_id IS NOT NULL THEN
      PERFORM recalculate_account_balance(v_to_account_id);
    END IF;
    
    -- Limpeza de pai órfão (apenas se pai não é is_fixed=true)
    IF v_real_parent_id IS NOT NULL AND v_real_parent_id <> p_transaction_id THEN
      -- ✅ BUG FIX #4: Lock na transação pai antes de verificar filhos
      SELECT is_fixed INTO v_parent_is_fixed
      FROM transactions
      WHERE id = v_real_parent_id AND user_id = p_user_id
      FOR UPDATE; -- Lock exclusivo no pai
      
      -- Travar os filhos e depois contar: "COUNT(*) ... FOR UPDATE" é recusado
      -- pelo Postgres e fazia TODA exclusão de "apenas esta" em série falhar
      PERFORM 1 FROM transactions
      WHERE parent_transaction_id = v_real_parent_id AND user_id = p_user_id
      FOR UPDATE;
      SELECT COUNT(*) INTO v_remaining_children_count
      FROM transactions
      WHERE parent_transaction_id = v_real_parent_id AND user_id = p_user_id;
      
      IF v_remaining_children_count = 0 AND (v_parent_is_fixed = false OR v_parent_is_fixed IS NULL) THEN
        DELETE FROM transactions
        WHERE id = v_real_parent_id AND user_id = p_user_id;
        v_deleted_count := v_deleted_count + 1;
      END IF;
    END IF;
    
    RETURN QUERY SELECT true, v_deleted_count, 'Transaction deleted'::TEXT;
    RETURN;
  END IF;

  -- =====================================
  -- Para scopes 'all' e 'current-and-remaining', determinar o parent
  -- =====================================
  
  -- Se a transação tem um parent, usar o parent. Senão, a própria transação é o parent.
  v_parent_id := COALESCE(v_real_parent_id, p_transaction_id);

  -- ✅ BUG FIX #4: Lock no pai e em todas as filhas antes de coletar dados
  -- Isso previne que novas transações filhas sejam inseridas durante a operação
  PERFORM 1 FROM transactions 
  WHERE user_id = p_user_id 
    AND (id = v_parent_id OR parent_transaction_id = v_parent_id)
  FOR UPDATE; -- Lock exclusivo em todas as transações relacionadas

  -- Coletar contas afetadas
  SELECT array_agg(DISTINCT account_id) INTO v_affected_accounts
  FROM transactions
  WHERE user_id = p_user_id 
    AND (id = v_parent_id OR parent_transaction_id = v_parent_id);

  -- Contar filhas por status (já estão travadas pelo FOR UPDATE anterior)
  SELECT COUNT(*) INTO v_completed_children_count
  FROM transactions 
  WHERE parent_transaction_id = v_parent_id 
    AND status = 'completed'
    AND user_id = p_user_id;
    
  SELECT COUNT(*) INTO v_pending_children_count
  FROM transactions 
  WHERE parent_transaction_id = v_parent_id 
    AND status = 'pending'
    AND user_id = p_user_id;

  -- =====================================
  -- PARCELAS: "esta e próximas" e "todas" apagam as parcelas, concluídas ou não.
  -- (A regra de preservar concluídas abaixo é das séries fixas; aplicada a
  -- parcelas, "esta e próximas" não apagava nada e "todas" só a parcela 1.)
  -- =====================================
  IF v_is_installment AND p_scope IN ('current-and-remaining', 'all') THEN
    DELETE FROM transactions
    WHERE user_id = p_user_id
      AND (id = v_parent_id OR parent_transaction_id = v_parent_id)
      AND (p_scope = 'all' OR current_installment >= v_current_installment);
    GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

    IF v_affected_accounts IS NOT NULL THEN
      FOREACH v_acc IN ARRAY v_affected_accounts LOOP
        IF v_acc IS NOT NULL THEN
          PERFORM recalculate_account_balance(v_acc);
        END IF;
      END LOOP;
    END IF;

    RETURN QUERY SELECT true, v_deleted_count, format('Deleted %s installments', v_deleted_count)::TEXT;
    RETURN;
  END IF;

  -- =====================================
  -- SÉRIE FIXA, a partir de uma OCORRÊNCIA (tela Lançamentos): apaga só as
  -- pendentes. As pagas continuam na série e o principal (a recorrência no
  -- Planejamento) fica; ele só é excluído pelo Planejamento, que envia o
  -- próprio principal.
  -- =====================================
  IF v_real_parent_id IS NOT NULL AND v_real_parent_id <> p_transaction_id
     AND p_scope IN ('current-and-remaining', 'all')
     AND EXISTS (SELECT 1 FROM transactions WHERE id = v_real_parent_id AND user_id = p_user_id AND is_fixed = true)
  THEN
    DELETE FROM transactions
    WHERE user_id = p_user_id
      AND parent_transaction_id = v_real_parent_id
      AND status = 'pending'
      AND (p_scope = 'all' OR date >= v_transaction_date);
    GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

    IF v_affected_accounts IS NOT NULL THEN
      FOREACH v_acc IN ARRAY v_affected_accounts LOOP
        IF v_acc IS NOT NULL THEN
          PERFORM recalculate_account_balance(v_acc);
        END IF;
      END LOOP;
    END IF;

    RETURN QUERY SELECT true, v_deleted_count, format('Deleted %s pending, series kept', v_deleted_count)::TEXT;
    RETURN;
  END IF;

  -- =====================================
  -- SCOPE: CURRENT-AND-REMAINING
  -- =====================================
  IF p_scope = 'current-and-remaining' THEN
    DELETE FROM transactions 
    WHERE user_id = p_user_id 
      AND parent_transaction_id = v_parent_id
      AND date >= v_transaction_date
      AND status = 'pending';
    GET DIAGNOSTICS v_deleted_count = ROW_COUNT;
    
    DELETE FROM transactions 
    WHERE id = v_parent_id 
      AND user_id = p_user_id
      AND status = 'pending'
      AND date >= v_transaction_date;
    GET DIAGNOSTICS v_temp_count = ROW_COUNT;
    v_deleted_count := v_deleted_count + v_temp_count;
    
    IF v_affected_accounts IS NOT NULL THEN
      FOREACH v_acc IN ARRAY v_affected_accounts LOOP
        IF v_acc IS NOT NULL THEN
          PERFORM recalculate_account_balance(v_acc);
        END IF;
      END LOOP;
    END IF;
    
    RETURN QUERY SELECT true, v_deleted_count, format('Deleted %s pending from date', v_deleted_count)::TEXT;
    RETURN;
  END IF;

  -- =====================================
  -- SCOPE: ALL - Deletar TUDO ou preservar concluídas (sem badge Fixa)
  -- =====================================
  IF p_scope = 'all' THEN
    IF v_completed_children_count > 0 THEN
      -- TEM FILHAS CONCLUÍDAS:
      -- 1. Deletar TODAS as filhas PENDENTES
      -- 2. Converter filhas CONCLUÍDAS para transações normais (is_fixed = false)
      -- 3. Deletar o PAI completamente
      
      -- PASSO 1: Deletar TODAS as filhas PENDENTES
      DELETE FROM transactions 
      WHERE user_id = p_user_id 
        AND parent_transaction_id = v_parent_id
        AND status = 'pending';
      GET DIAGNOSTICS v_deleted_count = ROW_COUNT;
      
      -- PASSO 2: Converter filhas CONCLUÍDAS para transações normais
      -- Removendo is_fixed e parent_transaction_id para que apareçam
      -- na página Transações como transações comuns
      UPDATE transactions
      SET is_fixed = false,
          parent_transaction_id = NULL
      WHERE user_id = p_user_id 
        AND parent_transaction_id = v_parent_id
        AND status = 'completed';
      
      -- PASSO 3: Deletar o PAI completamente
      DELETE FROM transactions 
      WHERE id = v_parent_id 
        AND user_id = p_user_id;
      GET DIAGNOSTICS v_temp_count = ROW_COUNT;
      v_deleted_count := v_deleted_count + v_temp_count;
      
      -- PASSO 4: Recalcular saldos
      IF v_affected_accounts IS NOT NULL THEN
        FOREACH v_acc IN ARRAY v_affected_accounts LOOP
          IF v_acc IS NOT NULL THEN
            PERFORM recalculate_account_balance(v_acc);
          END IF;
        END LOOP;
      END IF;
      
      RETURN QUERY SELECT true, v_deleted_count, 
        format('Deleted %s pending + parent, converted %s completed to regular', 
               v_deleted_count - 1, v_completed_children_count)::TEXT;
      RETURN;
      
    ELSE
      -- NÃO TEM FILHAS CONCLUÍDAS: Deletar tudo normalmente
      
      -- PASSO 1: Deletar todas as filhas
      DELETE FROM transactions 
      WHERE user_id = p_user_id 
        AND parent_transaction_id = v_parent_id;
      GET DIAGNOSTICS v_deleted_count = ROW_COUNT;
      
      -- PASSO 2: Deletar o pai
      DELETE FROM transactions 
      WHERE id = v_parent_id 
        AND user_id = p_user_id;
      GET DIAGNOSTICS v_temp_count = ROW_COUNT;
      v_deleted_count := v_deleted_count + v_temp_count;
      
      -- PASSO 3: Recalcular saldos
      IF v_affected_accounts IS NOT NULL THEN
        FOREACH v_acc IN ARRAY v_affected_accounts LOOP
          IF v_acc IS NOT NULL THEN
            PERFORM recalculate_account_balance(v_acc);
          END IF;
        END LOOP;
      END IF;
      
      RETURN QUERY SELECT true, v_deleted_count, format('Deleted all %s transactions', v_deleted_count)::TEXT;
      RETURN;
    END IF;
  END IF;

  -- Scope inválido
  RETURN QUERY SELECT false, 0, format('Invalid scope: %s', p_scope)::TEXT;
  
EXCEPTION WHEN OTHERS THEN
  RETURN QUERY SELECT false, 0, SQLERRM;
END;
$function$;

NOTIFY pgrst, 'reload schema';

COMMIT;
