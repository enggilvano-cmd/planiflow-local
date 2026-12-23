-- =============================================================================
-- Editar valor de transferência / pagamento de fatura invertia o sinal
--
-- Duas peças gravavam a outra linha do par com regras diferentes:
--   - atomic_update_transaction: tratava toda transferência como SAÍDA (-) e
--     gravava o par com o valor oposto;
--   - gatilho handle_transfer_update: entrada = ABS, saída = -ABS, aplicando
--     as duas regras na MESMA linha quando o par aponta um para o outro.
-- Editando pela linha de ENTRADA (ex.: 3000 -> 2500), a saída terminava
-- POSITIVA e a conta de origem ganhava o valor (caso real em 23/12).
-- Pagamento de fatura (par mútuo) teria o mesmo efeito na conta pagadora.
--
-- Agora:
--   - a entrada da transferência fica positiva na edição;
--   - o gatilho grava em cada linha vinculada exatamente o OPOSTO da editada,
--     uma vez só (vale para transferência e pagamento de fatura);
--   - repara pares já invertidos (saída positiva / entrada negativa).
-- Idempotente.
-- =============================================================================

BEGIN;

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
      IF v_type = 'transfer' AND v_to_account_id IS NULL AND v_linked_transaction_id IS NOT NULL THEN
        -- Entrada da transferência (linha na conta de destino): positiva.
        -- Antes ficava negativa, e a saída (oposto) positiva: a conta de
        -- origem GANHAVA o valor ao editar pela linha de entrada.
        v_amount := ABS(v_amount);
      ELSIF v_type = 'expense' OR v_type = 'transfer' THEN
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

CREATE OR REPLACE FUNCTION public.handle_transfer_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_linked RECORD;
BEGIN
  -- Evita recursão (a atualização da outra linha dispara este gatilho de novo)
  IF pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;

  IF NEW.amount = OLD.amount AND NEW.date = OLD.date AND NEW.account_id = OLD.account_id THEN
    RETURN NEW;
  END IF;

  -- Linhas do par: a que esta aponta e as que apontam para esta, cada uma UMA
  -- vez (no pagamento de fatura as duas apontam uma para a outra). A outra
  -- linha é sempre o oposto exato desta.
  FOR v_linked IN
    SELECT id, account_id FROM public.transactions
    WHERE id <> NEW.id
      AND (id = NEW.linked_transaction_id OR linked_transaction_id = NEW.id)
  LOOP
    UPDATE public.transactions
    SET amount = -NEW.amount,
        date = NEW.date
    WHERE id = v_linked.id
      AND (amount IS DISTINCT FROM -NEW.amount OR date IS DISTINCT FROM NEW.date);

    PERFORM public.recalculate_account_balance(v_linked.account_id);
  END LOOP;

  PERFORM public.recalculate_account_balance(NEW.account_id);
  IF OLD.account_id IS DISTINCT FROM NEW.account_id THEN
    PERFORM public.recalculate_account_balance(OLD.account_id);
  END IF;

  RETURN NEW;
END;
$function$;

-- Reparo: transferências com sinal invertido. Vale o valor absoluto da
-- entrada; a saída volta a ser negativa (o gatilho acerta a entrada e os saldos).
UPDATE public.transactions o
SET amount = -ABS(i.amount)
FROM public.transactions i
WHERE i.linked_transaction_id = o.id
  AND o.to_account_id IS NOT NULL
  AND (o.amount > 0 OR i.amount < 0);

COMMIT;
