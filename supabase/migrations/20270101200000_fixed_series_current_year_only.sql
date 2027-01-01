-- =============================================================================
-- Lançamento fixo novo: só os meses do ano corrente
--
-- Antes a criação gerava o resto do ano MAIS os 12 meses do ano seguinte (24
-- lançamentos em janeiro). Agora vai do mês da data até dezembro; os 12 meses
-- seguintes são criados pelos botões "Gerar 12 meses" (individual ou geral).
-- Vale para Planejamento, Lançamentos, importação e sincronização offline.
--
-- Só recria a função; séries já existentes não mudam. Idempotente.
-- Requer 20270101100000_planning_edit_fixes.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION "public"."atomic_create_fixed_transaction"("p_user_id" "uuid", "p_description" "text", "p_amount" numeric, "p_date" "date", "p_type" "public"."transaction_type", "p_category_id" "uuid", "p_account_id" "uuid", "p_status" "public"."transaction_status" DEFAULT 'pending'::"public"."transaction_status", "p_is_provision" boolean DEFAULT false) RETURNS TABLE("success" boolean, "parent_id" "uuid", "created_count" integer, "error_message" "text")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_parent_id UUID;
  v_account_type TEXT;
  v_current_date DATE;
  v_count INTEGER := 0;
  v_calculated_amount NUMERIC(12,2);
  v_day_of_month INTEGER;
  v_current_year INTEGER;
  v_current_month INTEGER;
  v_months_to_create INTEGER;
  v_first_amount NUMERIC(12,2);
  v_month_start DATE;
BEGIN
  -- Validar user_id
  IF NOT validate_user_access(p_user_id) THEN
    RETURN QUERY SELECT false, NULL::UUID, 0, 'Unauthorized: user_id validation failed'::TEXT;
    RETURN;
  END IF;

  -- Validar account ownership
  SELECT type INTO v_account_type
  FROM accounts
  WHERE id = p_account_id AND user_id = p_user_id;

  IF v_account_type IS NULL THEN
    RETURN QUERY SELECT false, NULL::UUID, 0, 'Account not found or does not belong to user'::TEXT;
    RETURN;
  END IF;

  -- Validar category ownership (se fornecido)
  IF p_category_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM categories 
      WHERE id = p_category_id AND user_id = p_user_id
    ) THEN
      RETURN QUERY SELECT false, NULL::UUID, 0, 'Category not found or does not belong to user'::TEXT;
      RETURN;
    END IF;
  END IF;

  -- Calcular amount com sinal correto e GARANTIR 2 casas decimais
  v_calculated_amount := ROUND(
    CASE 
      WHEN p_type = 'expense' THEN -ABS(p_amount)
      ELSE ABS(p_amount)
    END, 
  2);

  -- Extrair informações da data inicial
  v_day_of_month := EXTRACT(DAY FROM p_date);
  v_current_year := EXTRACT(YEAR FROM p_date);
  v_current_month := EXTRACT(MONTH FROM p_date);

  -- Meses a criar: do mês da data até dezembro do MESMO ano. O ano seguinte é
  -- gerado só pelo botão "Gerar 12 meses" do Planejamento.
  v_months_to_create := 12 - v_current_month + 1;

  -- Criar transação parent SEMPRE como 'pending'
  INSERT INTO transactions (
    user_id, description, amount, date, type, category_id, account_id,
    status, is_fixed, is_provision
  ) VALUES (
    p_user_id, p_description, v_calculated_amount, p_date, p_type, p_category_id,
    p_account_id, 'pending', true, p_is_provision
  ) RETURNING id INTO v_parent_id;

  v_count := 1;

  -- Valor previsto: o que já foi gasto na categoria reduz SÓ o primeiro mês.
  -- (Antes o valor reduzido era copiado para todos os meses seguintes.)
  -- Mesma regra do gatilho: fixas não consomem o previsto, e com dois previstos
  -- na categoria só o mais antigo é descontado.
  v_first_amount := v_calculated_amount;
  IF p_is_provision AND p_category_id IS NOT NULL
     AND public.find_month_provision(p_user_id, p_category_id, p_date) IS NULL THEN
    v_first_amount := ROUND(v_calculated_amount - public.month_real_total(p_user_id, p_category_id, p_date), 2);
  END IF;

  -- Criar PRIMEIRA FILHA com a MESMA DATA da parent
  INSERT INTO transactions (
    user_id, description, amount, date, type, category_id, account_id,
    status, is_fixed, parent_transaction_id, is_provision
  ) VALUES (
    p_user_id, p_description, v_first_amount, p_date, p_type, p_category_id,
    p_account_id, p_status, true, v_parent_id, p_is_provision
  );

  -- Recalcular saldo apenas se a primeira filha for 'completed'
  IF p_status = 'completed' THEN
    PERFORM recalculate_account_balance(p_account_id);
  END IF;

  v_count := v_count + 1;

  v_month_start := date_trunc('month', p_date)::date;

  -- Gerar transações filhas para os meses subsequentes (sempre 'pending')
  FOR i IN 2..v_months_to_create LOOP
    -- Dia do fixo, limitado ao último dia do mês. (Antes, depois de fevereiro,
    -- uma série do dia 29 ou 30 caía no dia 31 em março.)
    v_current_date := public.series_date(v_month_start, i - 1, v_day_of_month);

    -- Validar período bloqueado
    IF is_period_locked(p_user_id, v_current_date) THEN
      EXIT;
    END IF;

    -- Inserir transação filha
    INSERT INTO transactions (
      user_id, description, amount, date, type, category_id, account_id,
      status, is_fixed, parent_transaction_id, is_provision
    ) VALUES (
      p_user_id, p_description, v_calculated_amount, v_current_date, p_type, p_category_id,
      p_account_id, 'pending', true, v_parent_id, p_is_provision
    );

    v_count := v_count + 1;
  END LOOP;

  RETURN QUERY SELECT true, v_parent_id, v_count, NULL::TEXT;
EXCEPTION WHEN OTHERS THEN
  RETURN QUERY SELECT false, NULL::UUID, 0, SQLERRM;
END;
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
