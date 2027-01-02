-- =============================================================================
-- Previsto ultrapassado fora dos totais
--
-- Quando os lançamentos de uma categoria passam do previsto do mês, o "resto" do
-- previsto fica com o sinal invertido (ex.: previsto 1.000, gasto 1.200 → +200).
-- Os totais somavam esse resto: as despesas saíam 200 a mais (1.400) e, nas
-- receitas, o total saía menor que o real. Na lista ele já aparece como R$ 0,00.
--
-- Muda só a leitura: nenhum lançamento nem saldo é alterado.
-- As duas funções são as que estão em produção, com um filtro a mais.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.get_dashboard_metrics(p_user_id uuid, p_date_from date, p_date_to date)
 RETURNS TABLE(period_income numeric, period_expenses numeric, balance numeric, pending_income numeric, pending_expenses numeric, credit_card_expenses numeric, pending_income_count bigint, pending_expenses_count bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_auth_user_id UUID;
BEGIN
  PERFORM public.assert_active_access(); -- conta ativa (auditoria 2)
  -- Security: validar que p_user_id = usuário autenticado
  v_auth_user_id := auth.uid();
  IF v_auth_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated: auth.uid() is NULL';
  END IF;
  IF v_auth_user_id != p_user_id THEN
    RAISE EXCEPTION 'Unauthorized: user_id (%) does not match authenticated user (%)',
      p_user_id::text, v_auth_user_id::text;
  END IF;

  RETURN QUERY
  WITH filtered_transactions AS (
    SELECT 
      t.type,
      t.amount,
      t.status,
      t.account_id,
      a.type as account_type
    FROM transactions t
    INNER JOIN accounts a ON t.account_id = a.id
    WHERE t.user_id = p_user_id
      -- EXCLUIR transferências
      AND t.type != 'transfer'
      AND t.to_account_id IS NULL
      AND t.linked_transaction_id IS NULL -- transferência ou pagamento de fatura
      -- EXCLUIR Saldo Inicial
      AND t.description != 'Saldo Inicial'
      -- EXCLUIR apenas o PAI de transações fixas (templates)
      AND (t.parent_transaction_id IS NOT NULL OR t.is_fixed IS NOT TRUE OR t.is_fixed IS NULL)
      -- Previsto ultrapassado: o resto fica com o sinal invertido e vale zero na soma
      -- (os lançamentos reais que o ultrapassaram já entram pelo valor inteiro)
      AND NOT (COALESCE(t.is_provision, false)
               AND ((t.type = 'expense' AND t.amount > 0) OR (t.type = 'income' AND t.amount < 0)))
      
      -- Filtro de data
      AND (p_date_from IS NULL OR t.date >= p_date_from)
      AND (p_date_to IS NULL OR t.date <= p_date_to)
  )
  SELECT 
    -- Totais Gerais
    COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0)::NUMERIC as period_income,
    COALESCE(SUM(CASE WHEN type = 'expense' THEN ABS(amount) ELSE 0 END), 0)::NUMERIC as period_expenses,
    COALESCE(
      SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END) - 
      SUM(CASE WHEN type = 'expense' THEN ABS(amount) ELSE 0 END), 
      0
    )::NUMERIC as balance,
    
    -- Pendentes
    COALESCE(SUM(CASE WHEN type = 'income' AND status = 'pending' THEN amount ELSE 0 END), 0)::NUMERIC as pending_income,
    COALESCE(SUM(CASE WHEN type = 'expense' AND status = 'pending' THEN ABS(amount) ELSE 0 END), 0)::NUMERIC as pending_expenses,
    
    -- Cartão de Crédito
    COALESCE(SUM(CASE WHEN type = 'expense' AND account_type = 'credit' THEN ABS(amount) ELSE 0 END), 0)::NUMERIC as credit_card_expenses,
    
    -- Contagens
    COUNT(CASE WHEN type = 'income' AND status = 'pending' THEN 1 END) as pending_income_count,
    COUNT(CASE WHEN type = 'expense' AND status = 'pending' THEN 1 END) as pending_expenses_count
  FROM filtered_transactions;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_transactions_totals(p_user_id uuid, p_type text DEFAULT 'all'::text, p_status text DEFAULT 'all'::text, p_account_id text DEFAULT 'all'::text, p_category_id text DEFAULT 'all'::text, p_account_type text DEFAULT 'all'::text, p_is_fixed boolean DEFAULT NULL::boolean, p_is_provision boolean DEFAULT NULL::boolean, p_date_from date DEFAULT NULL::date, p_date_to date DEFAULT NULL::date, p_search text DEFAULT NULL::text, p_invoice_month text DEFAULT 'all'::text, p_include_transfers boolean DEFAULT false)
 RETURNS TABLE(total_income numeric, total_expenses numeric, balance numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_auth_user_id UUID;
BEGIN
  PERFORM public.assert_active_access(); -- conta ativa (auditoria 2)
  -- Security: validar que p_user_id = usuário autenticado
  v_auth_user_id := auth.uid();
  IF v_auth_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated: auth.uid() is NULL';
  END IF;
  IF v_auth_user_id != p_user_id THEN
    RAISE EXCEPTION 'Unauthorized: user_id (%) does not match authenticated user (%)',
      p_user_id::text, v_auth_user_id::text;
  END IF;

  RETURN QUERY
  WITH filtered_transactions AS (
    SELECT 
      t.type,
      t.amount,
      t.status,
      t.account_id,
      t.category_id,
      t.description,
      t.invoice_month,
      t.is_fixed,
      t.is_provision,
      t.linked_transaction_id,
      t.to_account_id,
      a.type as account_type
    FROM transactions t
    INNER JOIN accounts a ON t.account_id = a.id
    WHERE t.user_id = p_user_id
      -- EXCLUIR transferências SE p_include_transfers for FALSE
      AND (
        p_include_transfers IS TRUE 
        OR (
          t.type != 'transfer'
          AND t.to_account_id IS NULL
          AND t.linked_transaction_id IS NULL -- transferência ou pagamento de fatura
        )
      )
      -- EXCLUIR apenas o PAI de transações fixas
      AND (t.parent_transaction_id IS NOT NULL OR t.is_fixed IS NOT TRUE OR t.is_fixed IS NULL)
      -- EXCLUIR Saldo Inicial
      AND t.description != 'Saldo Inicial'
      -- Previsto ultrapassado: o resto fica com o sinal invertido e vale zero na soma
      -- (os lançamentos reais que o ultrapassaram já entram pelo valor inteiro)
      AND NOT (COALESCE(t.is_provision, false)
               AND ((t.type = 'expense' AND t.amount > 0) OR (t.type = 'income' AND t.amount < 0)))
      
      -- Filtros
      AND (p_type = 'all' OR t.type::text = p_type OR (p_type = 'transfer' AND t.linked_transaction_id IS NOT NULL))
      AND (p_status = 'all' OR t.status::text = p_status)
      AND (p_account_id = 'all' OR t.account_id = p_account_id::uuid)
      AND (p_category_id = 'all' OR t.category_id = p_category_id::uuid)
      AND (p_account_type = 'all' OR a.type::text = p_account_type)
      AND (p_is_fixed IS NULL OR t.is_fixed = p_is_fixed)
      AND (p_is_provision IS NULL OR t.is_provision = p_is_provision)
      AND (p_date_from IS NULL OR t.date >= p_date_from)
      AND (p_date_to IS NULL OR t.date <= p_date_to)
      AND (p_invoice_month = 'all' OR t.invoice_month = p_invoice_month)
      AND (p_search IS NULL OR p_search = '' OR LOWER(t.description) LIKE '%' || LOWER(p_search) || '%')
  )
  SELECT 
    COALESCE(SUM(
      CASE 
        WHEN type = 'income' THEN amount 
        WHEN type = 'transfer' AND linked_transaction_id IS NOT NULL AND to_account_id IS NULL THEN amount 
        ELSE 0 
      END
    ), 0)::NUMERIC as total_income,
    
    COALESCE(SUM(
      CASE 
        WHEN type = 'expense' THEN ABS(amount) 
        WHEN type = 'transfer' AND (to_account_id IS NOT NULL OR linked_transaction_id IS NULL) THEN ABS(amount)
        ELSE 0 
      END
    ), 0)::NUMERIC as total_expenses,
    
    COALESCE(
      SUM(
        CASE 
          WHEN type = 'income' THEN amount 
          WHEN type = 'transfer' AND linked_transaction_id IS NOT NULL AND to_account_id IS NULL THEN amount 
          ELSE 0 
        END
      ) - 
      SUM(
        CASE 
          WHEN type = 'expense' THEN ABS(amount) 
          WHEN type = 'transfer' AND (to_account_id IS NOT NULL OR linked_transaction_id IS NULL) THEN ABS(amount)
          ELSE 0 
        END
      ), 
      0
    )::NUMERIC as balance
  FROM filtered_transactions;
END;
$function$;
