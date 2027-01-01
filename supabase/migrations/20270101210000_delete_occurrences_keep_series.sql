-- =============================================================================
-- Excluir ocorrências em Lançamentos não remove a recorrência do Planejamento
--
-- Antes, "Todas" (e "Esta e próximas" a partir do 1º mês) apagava também o
-- principal da série, e o lançamento sumia do Planejamento. Agora, a partir de
-- uma ocorrência, só as pendentes são apagadas. Excluir pelo Planejamento
-- continua removendo a série. Parcelas e exclusão de "apenas esta" não mudam.
--
-- Só recria a função; não altera lançamentos. Idempotente.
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
