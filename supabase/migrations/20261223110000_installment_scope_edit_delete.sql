-- =============================================================================
-- Parcelas: editar e excluir "esta e próximas" / "todas"
--
-- Modelo: a parcela 1 é a "mãe"; todas as parcelas (inclusive ela) têm
-- parent_transaction_id = id da parcela 1. Parcelas de cartão nascem 'completed'.
--
-- Exclusão (atomic_delete_transaction):
--   - "esta e próximas" só apagava PENDENTES (regra das séries fixas): em
--     parcelas, todas concluídas, não apagava nada e respondia sucesso.
--   - "todas" com parcelas concluídas apagava só a parcela 1 e soltava as
--     demais como lançamentos avulsos.
--   - "apenas esta" em parcela ou lançamento de série fixa FALHAVA sempre
--     ("FOR UPDATE is not allowed with aggregate functions").
--   - "apenas esta" na parcela 1 soltava as outras (FK ON DELETE SET NULL).
--   Agora: parcelas são apagadas qualquer que seja o status; ao apagar a mãe,
--   a próxima parcela vira a mãe. Séries fixas continuam com a regra antiga.
--
-- Edição (atomic_update_transaction), com várias parcelas:
--   - data e mês da fatura iam IGUAIS para todas. Agora cada parcela mantém sua
--     distância da editada (1 mês por parcela).
--
-- Também religa séries que já ficaram soltas.
-- Funções baseadas na definição atual do servidor. Idempotente.
-- =============================================================================

BEGIN;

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

CREATE OR REPLACE FUNCTION public.atomic_update_transaction(p_user_id uuid, p_transaction_id uuid, p_updates jsonb, p_scope text DEFAULT 'current'::text)
 RETURNS TABLE(updated_count integer, affected_accounts uuid[], success boolean, error_message text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_transaction_date DATE;
  v_parent_id UUID;
  v_linked_transaction_id UUID;
  v_to_account_id UUID;
  v_reverse_linked_id UUID;
  v_current_installment INTEGER;
  v_is_fixed BOOLEAN;
  v_is_recurring BOOLEAN;
  v_parent_is_fixed BOOLEAN;
  v_parent_is_recurring BOOLEAN;
  v_transaction_ids UUID[];
  v_affected_accounts UUID[];
  v_updated_count INTEGER := 0;
  v_old_account_id UUID;
  v_new_account_id UUID;
  v_amount NUMERIC;
  v_type transaction_type;
  v_current_type transaction_type;
  v_linked_amount NUMERIC;
  v_linked_type transaction_type;
  v_new_date DATE;
  v_new_invoice_month TEXT;
  v_old_invoice_month TEXT;
  v_month_shift INTEGER;
BEGIN
  -- [security_hardening 2026-12-21]
  PERFORM public.assert_user_access(p_user_id);

  -- Buscar transação
  SELECT
    date,
    parent_transaction_id,
    linked_transaction_id,
    to_account_id,
    current_installment,
    account_id,
    type,
    is_fixed,
    is_recurring
  INTO
    v_transaction_date,
    v_parent_id,
    v_linked_transaction_id,
    v_to_account_id,
    v_current_installment,
    v_old_account_id,
    v_current_type,
    v_is_fixed,
    v_is_recurring
  FROM transactions
  WHERE id = p_transaction_id AND user_id = p_user_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 0, NULL::UUID[], false, 'Transaction not found'::TEXT;
    RETURN;
  END IF;

  -- Se for filha de fixa/recorrente, herdar flags do parent
  IF v_parent_id IS NOT NULL THEN
    SELECT is_fixed, is_recurring
    INTO v_parent_is_fixed, v_parent_is_recurring
    FROM transactions
    WHERE id = v_parent_id AND user_id = p_user_id;

    IF v_parent_is_fixed IS TRUE THEN
      v_is_fixed := true;
    END IF;

    IF v_parent_is_recurring IS TRUE THEN
      v_is_recurring := true;
    END IF;
  END IF;

  -- Validar período não está fechado
  IF is_period_locked(p_user_id, v_transaction_date) THEN
    RETURN QUERY SELECT 0, NULL::UUID[], false, 'Period is locked'::TEXT;
    RETURN;
  END IF;

  -- Determinar transações a atualizar baseado no scope
  IF p_scope = 'current' THEN
    v_transaction_ids := ARRAY[p_transaction_id];
  ELSIF p_scope = 'current-and-remaining' THEN
    IF v_current_installment IS NOT NULL AND v_parent_id IS NOT NULL THEN
      SELECT ARRAY_AGG(id) INTO v_transaction_ids
      FROM transactions
      WHERE parent_transaction_id = v_parent_id
        AND current_installment >= v_current_installment
        AND user_id = p_user_id;
    ELSIF (v_is_fixed = true OR v_is_recurring = true) THEN
      IF v_parent_id IS NOT NULL THEN
        SELECT ARRAY_AGG(id) INTO v_transaction_ids
        FROM transactions
        WHERE parent_transaction_id = v_parent_id
          AND date >= v_transaction_date
          AND user_id = p_user_id;
      ELSE
        SELECT ARRAY_AGG(id) INTO v_transaction_ids
        FROM transactions
        WHERE (id = p_transaction_id OR parent_transaction_id = p_transaction_id)
          AND date >= v_transaction_date
          AND user_id = p_user_id;
      END IF;
    ELSE
      v_transaction_ids := ARRAY[p_transaction_id];
    END IF;
  ELSE -- 'all'
    IF v_parent_id IS NOT NULL THEN
      SELECT ARRAY_AGG(id) INTO v_transaction_ids
      FROM transactions
      WHERE parent_transaction_id = v_parent_id
        AND user_id = p_user_id;
    ELSIF (v_is_fixed = true OR v_is_recurring = true OR v_current_installment IS NOT NULL) THEN
      SELECT ARRAY_AGG(id) INTO v_transaction_ids
      FROM transactions
      WHERE (id = p_transaction_id OR parent_transaction_id = p_transaction_id)
        AND user_id = p_user_id;
    ELSE
      v_transaction_ids := ARRAY[p_transaction_id];
    END IF;
  END IF;

  v_new_date := (p_updates->>'date')::DATE;
  v_new_invoice_month := NULLIF(p_updates->>'invoice_month', '');
  SELECT invoice_month INTO v_old_invoice_month FROM transactions WHERE id = p_transaction_id;
  IF v_new_invoice_month IS NOT NULL AND v_old_invoice_month IS NOT NULL THEN
    -- meses entre o mês antigo e o novo da parcela editada
    v_month_shift := (split_part(v_new_invoice_month, '-', 1)::int * 12 + split_part(v_new_invoice_month, '-', 2)::int)
                   - (split_part(v_old_invoice_month, '-', 1)::int * 12 + split_part(v_old_invoice_month, '-', 2)::int);
  END IF;

  -- INÍCIO DA TRANSAÇÃO EXPLÍCITA
  BEGIN
    -- Coletar conta antiga
    v_affected_accounts := ARRAY[v_old_account_id];

    -- Determinar o tipo da transação (pode estar sendo atualizado)
    v_type := COALESCE((p_updates->>'type')::transaction_type, v_current_type);

    -- Ajustar o sinal do amount baseado no tipo
    IF p_updates ? 'amount' THEN
      v_amount := (p_updates->>'amount')::NUMERIC;
      IF v_type = 'expense' OR v_type = 'transfer' THEN
        v_amount := -ABS(v_amount);
      ELSIF v_type = 'income' THEN
        v_amount := ABS(v_amount);
      END IF;
    END IF;

    -- Atualizar transações dinamicamente baseado no JSONB
    UPDATE transactions SET
      description = COALESCE((p_updates->>'description')::TEXT, description),
      amount = COALESCE(v_amount, amount),
      -- Data e mês da fatura em várias parcelas: antes todas ficavam com o MESMO
      -- valor. Agora cada uma mantém sua distância da parcela editada
      -- (parcelas: 1 mês por parcela; outras séries: o mesmo deslocamento).
      date = CASE
        WHEN v_new_date IS NULL THEN date
        WHEN id = p_transaction_id THEN v_new_date
        WHEN v_current_installment IS NOT NULL AND current_installment IS NOT NULL
          THEN (v_new_date + make_interval(months => current_installment - v_current_installment))::date
        ELSE date + (v_new_date - v_transaction_date)
      END,
      type = COALESCE((p_updates->>'type')::transaction_type, type),
      category_id = COALESCE((p_updates->>'category_id')::UUID, category_id),
      account_id = COALESCE((p_updates->>'account_id')::UUID, account_id),
      status = COALESCE((p_updates->>'status')::transaction_status, status),
      invoice_month = CASE
        WHEN v_new_invoice_month IS NULL THEN invoice_month
        WHEN id = p_transaction_id OR v_month_shift IS NULL OR invoice_month IS NULL THEN v_new_invoice_month
        ELSE to_char(to_date(invoice_month || '-01', 'YYYY-MM-DD') + make_interval(months => v_month_shift), 'YYYY-MM')
      END,
      invoice_month_overridden = COALESCE((p_updates->>'invoice_month_overridden')::BOOLEAN, invoice_month_overridden),
      updated_at = now()
    WHERE id = ANY(v_transaction_ids);

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    -- BUSCAR TRANSAÇÃO VINCULADA EM AMBAS AS DIREÇÕES
    -- 1. Se tem linked_transaction_id (é a transação de ENTRADA), usar ele
    IF v_linked_transaction_id IS NOT NULL THEN
      IF p_updates ? 'amount' THEN
        v_linked_amount := -v_amount;
      END IF;

      UPDATE transactions SET
        amount = COALESCE(v_linked_amount, amount),
        date = COALESCE((p_updates->>'date')::DATE, date),
        status = COALESCE((p_updates->>'status')::transaction_status, status),
        updated_at = now()
      WHERE id = v_linked_transaction_id AND user_id = p_user_id;

      SELECT account_id INTO v_new_account_id
      FROM transactions
      WHERE id = v_linked_transaction_id AND user_id = p_user_id;
      
      IF v_new_account_id IS NOT NULL THEN
        v_affected_accounts := v_affected_accounts || v_new_account_id;
      END IF;

      v_updated_count := v_updated_count + 1;
      
    -- 2. Se tem to_account_id (é a transação de SAÍDA), buscar a de ENTRADA
    ELSIF v_to_account_id IS NOT NULL THEN
      SELECT id INTO v_reverse_linked_id
      FROM transactions
      WHERE linked_transaction_id = p_transaction_id AND user_id = p_user_id
      LIMIT 1;
      
      IF v_reverse_linked_id IS NOT NULL THEN
        IF p_updates ? 'amount' THEN
          v_linked_amount := -v_amount;
        END IF;

        UPDATE transactions SET
          amount = COALESCE(v_linked_amount, amount),
          date = COALESCE((p_updates->>'date')::DATE, date),
          status = COALESCE((p_updates->>'status')::transaction_status, status),
          updated_at = now()
        WHERE id = v_reverse_linked_id AND user_id = p_user_id;

        SELECT account_id INTO v_new_account_id
        FROM transactions
        WHERE id = v_reverse_linked_id AND user_id = p_user_id;
        
        IF v_new_account_id IS NOT NULL THEN
          v_affected_accounts := v_affected_accounts || v_new_account_id;
        END IF;

        v_updated_count := v_updated_count + 1;
      END IF;
    END IF;

    -- Se mudou conta, adicionar nova conta afetada
    v_new_account_id := (p_updates->>'account_id')::UUID;
    IF v_new_account_id IS NOT NULL AND v_new_account_id != v_old_account_id THEN
      v_affected_accounts := v_affected_accounts || v_new_account_id;
    END IF;

    -- Recalcular saldos das contas afetadas
    FOR i IN 1..COALESCE(array_length(v_affected_accounts, 1), 0) LOOP
      PERFORM recalculate_account_balance(v_affected_accounts[i]);
    END LOOP;

    RETURN QUERY SELECT v_updated_count, v_affected_accounts, true, NULL::TEXT;

  EXCEPTION
    WHEN OTHERS THEN
      RETURN QUERY SELECT 0, NULL::UUID[], false, SQLERRM::TEXT;
  END;
END;
$function$;

-- Religar parcelas soltas: mesma compra (usuário, conta, descrição, nº de
-- parcelas), sem mãe, números de parcela distintos -> mãe = menor parcela.
WITH grupos AS (
  SELECT user_id, account_id, description, installments,
         (array_agg(id ORDER BY current_installment, date, id))[1] AS nova_mae
  FROM transactions
  WHERE parent_transaction_id IS NULL
    AND installments > 1 AND current_installment IS NOT NULL
    AND COALESCE(is_fixed, false) = false
  GROUP BY user_id, account_id, description, installments
  HAVING count(*) > 1 AND count(*) = count(DISTINCT current_installment)
)
UPDATE transactions t
SET parent_transaction_id = g.nova_mae
FROM grupos g
WHERE t.parent_transaction_id IS NULL
  AND t.user_id = g.user_id AND t.account_id = g.account_id
  AND t.description = g.description AND t.installments = g.installments
  AND t.current_installment IS NOT NULL AND COALESCE(t.is_fixed, false) = false;

COMMIT;
