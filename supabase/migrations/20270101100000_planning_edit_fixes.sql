-- =============================================================================
-- Planejamento e edição de despesas (verificação de 01/01/2027)
--
--   1. Editar um valor previsto mantém o desconto do que já foi gasto no mês
--   2. Mudar categoria ou mês de um lançamento move o desconto do previsto
--   3. Criar previsto com gastos no mês reduz só o primeiro mês
--   4. Lançamentos, "Esta e próximas"/"Todas" em séries fixas: meses pagos não
--      mudam, o dia novo vale igual para todos e o Planejamento acompanha
--   5. Dia 29/30/31 com a série começando em mês mais curto
--   6. Edição da série aceita day_of_month e is_provision
--
-- Só recria funções; NÃO altera lançamentos existentes. Idempotente.
-- Para desfazer: recriar as funções a partir das migrações 20260213182037
-- (criação e gatilho, com a proteção de 20261222080000), 20261222010000 e
-- 20261223200000.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- Auxiliares (internas: não são expostas na API)
-- -----------------------------------------------------------------------------
-- Mês de p_date + p_months, no dia p_day (limitado ao último dia do mês)
CREATE OR REPLACE FUNCTION public.series_date(p_date date, p_months integer, p_day integer)
RETURNS date LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT (m + make_interval(days => least(p_day, extract(day FROM m + interval '1 month - 1 day')::int) - 1))::date
  FROM (SELECT date_trunc('month', p_date::timestamp) + make_interval(months => p_months) AS m) x;
$$;

-- Previsto que recebe os descontos da categoria no mês (o mais antigo)
CREATE OR REPLACE FUNCTION public.find_month_provision(p_user_id uuid, p_category_id uuid, p_date date)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT id FROM transactions
  WHERE user_id = p_user_id AND category_id = p_category_id AND is_provision = true
    AND parent_transaction_id IS NOT NULL
    AND date >= date_trunc('month', p_date)::date
    AND date < (date_trunc('month', p_date) + interval '1 month')::date
  ORDER BY created_at, id
  LIMIT 1;
$$;

-- Soma (com sinal) dos lançamentos que consomem o previsto da categoria no mês
CREATE OR REPLACE FUNCTION public.month_real_total(p_user_id uuid, p_category_id uuid, p_date date)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(SUM(amount), 0) FROM transactions
  WHERE user_id = p_user_id AND category_id = p_category_id
    AND NOT COALESCE(is_provision, false) AND NOT COALESCE(is_fixed, false)
    AND date >= date_trunc('month', p_date)::date
    AND date < (date_trunc('month', p_date) + interval '1 month')::date;
$$;

-- Quanto já foi gasto do previsto p_id (0 se ele não é o que recebe descontos)
CREATE OR REPLACE FUNCTION public.provision_spent(p_id uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE((
    SELECT public.month_real_total(t.user_id, t.category_id, t.date)
    FROM transactions t
    WHERE t.id = p_id AND t.is_provision
      AND public.find_month_provision(t.user_id, t.category_id, t.date) = t.id
  ), 0);
$$;

-- Lançamento de valor p_diff entrou no mês/categoria: abate do previsto
CREATE OR REPLACE FUNCTION public.shift_month_provision(p_user_id uuid, p_category_id uuid, p_date date, p_diff numeric)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_account uuid;
  v_status public.transaction_status;
BEGIN
  IF p_category_id IS NULL OR COALESCE(p_diff, 0) = 0 THEN RETURN; END IF;

  UPDATE transactions SET amount = amount - p_diff, updated_at = now()
  WHERE id = public.find_month_provision(p_user_id, p_category_id, p_date)
  RETURNING account_id, status INTO v_account, v_status;

  IF v_status = 'completed' THEN
    PERFORM recalculate_account_balance(v_account);
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.series_date(date, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.find_month_provision(uuid, uuid, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.month_real_total(uuid, uuid, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.provision_spent(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shift_month_provision(uuid, uuid, date, numeric) FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Desconto automático dos previstos
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_provision_deduction()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_row record;
BEGIN
  -- Restauração de backup (restore_user_backup): linhas já vêm consistentes
  IF current_setting('planiflow.restoring', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;

  -- Evita recursão
  IF pg_trigger_depth() > 1 THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN v_row := OLD; ELSE v_row := NEW; END IF;

  -- Previstos não descontam a si mesmos; fixas não consomem o previsto
  IF COALESCE(v_row.is_provision, false) OR COALESCE(v_row.is_fixed, false) THEN
    RETURN v_row;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.category_id IS NOT DISTINCT FROM OLD.category_id
       AND date_trunc('month', NEW.date) = date_trunc('month', OLD.date) THEN
      PERFORM public.shift_month_provision(NEW.user_id, NEW.category_id, NEW.date, NEW.amount - OLD.amount);
    ELSE
      -- Mudou de categoria ou de mês: devolve no previsto antigo e desconta no novo
      PERFORM public.shift_month_provision(OLD.user_id, OLD.category_id, OLD.date, -OLD.amount);
      PERFORM public.shift_month_provision(NEW.user_id, NEW.category_id, NEW.date, NEW.amount);
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    PERFORM public.shift_month_provision(NEW.user_id, NEW.category_id, NEW.date, NEW.amount);
  ELSE
    PERFORM public.shift_month_provision(OLD.user_id, OLD.category_id, OLD.date, -OLD.amount);
  END IF;

  RETURN v_row;
END;
$$;

-- -----------------------------------------------------------------------------
-- Criação da série
-- -----------------------------------------------------------------------------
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

  -- Calcular quantos meses criar:
  -- Meses restantes do ano atual (incluindo mês atual) + 12 meses do ano seguinte
  v_months_to_create := (12 - v_current_month + 1) + 12;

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

-- -----------------------------------------------------------------------------
-- Edição pelos Lançamentos
-- -----------------------------------------------------------------------------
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
  v_is_series BOOLEAN;
  v_date_shift INTEGER;
  v_prov_base JSONB := '{}'::jsonb;
  r RECORD;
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

  -- Série fixa/recorrente (parcelas têm regra própria: todas mudam)
  v_is_series := (COALESCE(v_is_fixed, false) OR COALESCE(v_is_recurring, false)) AND v_current_installment IS NULL;

  -- Determinar transações a atualizar baseado no scope
  -- Séries: "esta e próximas" e "todas" não alteram meses já PAGOS (mudariam o
  -- saldo); só o lançamento aberto pelo usuário é editado mesmo se estiver pago.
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
          AND user_id = p_user_id
          AND (status = 'pending' OR id = p_transaction_id);
      ELSE
        SELECT ARRAY_AGG(id) INTO v_transaction_ids
        FROM transactions
        WHERE (id = p_transaction_id OR parent_transaction_id = p_transaction_id)
          AND date >= v_transaction_date
          AND user_id = p_user_id
          AND (status = 'pending' OR id = p_transaction_id);
      END IF;
    ELSE
      v_transaction_ids := ARRAY[p_transaction_id];
    END IF;
  ELSE -- 'all'
    IF v_parent_id IS NOT NULL THEN
      SELECT ARRAY_AGG(id) INTO v_transaction_ids
      FROM transactions
      WHERE parent_transaction_id = v_parent_id
        AND user_id = p_user_id
        AND (NOT v_is_series OR status = 'pending' OR id = p_transaction_id);
    ELSIF (v_is_fixed = true OR v_is_recurring = true OR v_current_installment IS NOT NULL) THEN
      SELECT ARRAY_AGG(id) INTO v_transaction_ids
      FROM transactions
      WHERE (id = p_transaction_id OR parent_transaction_id = p_transaction_id)
        AND user_id = p_user_id
        AND (NOT v_is_series OR status = 'pending' OR id = p_transaction_id);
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

    -- Séries: a data em vários meses é tratada depois, mês a mês
    IF v_is_series AND p_scope <> 'current' AND v_new_date IS NOT NULL THEN
      v_date_shift := (extract(year FROM v_new_date)::int * 12 + extract(month FROM v_new_date)::int)
                    - (extract(year FROM v_transaction_date)::int * 12 + extract(month FROM v_transaction_date)::int);
    END IF;

    -- Valores previstos: valor CHEIO de cada mês (sem o desconto do já gasto)
    SELECT COALESCE(jsonb_object_agg(t.id, t.amount + public.provision_spent(t.id)), '{}'::jsonb)
    INTO v_prov_base
    FROM transactions t
    WHERE t.id = ANY(v_transaction_ids) AND t.is_provision AND t.parent_transaction_id IS NOT NULL;

    -- Atualizar transações dinamicamente baseado no JSONB
    UPDATE transactions SET
      description = COALESCE((p_updates->>'description')::TEXT, description),
      amount = COALESCE(v_amount, amount),
      -- Data e mês da fatura em várias parcelas: antes todas ficavam com o MESMO
      -- valor. Agora cada uma mantém sua distância da parcela editada
      -- (parcelas: 1 mês por parcela; outras séries: o mesmo deslocamento).
      date = CASE
        WHEN v_new_date IS NULL OR v_date_shift IS NOT NULL THEN date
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

    -- Série: cada mês fica no MESMO DIA novo (limitado ao fim do mês). Antes
    -- somava-se a diferença em dias: do 31 para o 5, alguns meses caíam no 2 ou 4.
    -- A ordem evita esbarrar no mês vizinho ainda não movido (índice único).
    IF v_date_shift IS NOT NULL THEN
      FOR r IN
        SELECT t.id, t.date FROM transactions t
        WHERE t.id = ANY(v_transaction_ids)
        ORDER BY CASE WHEN v_date_shift > 0 THEN t.date END DESC, t.date ASC, t.id
      LOOP
        UPDATE transactions
        SET date = CASE WHEN r.id = p_transaction_id THEN v_new_date
                        ELSE public.series_date(r.date, v_date_shift, extract(day FROM v_new_date)::int) END
        WHERE id = r.id;
      END LOOP;
    END IF;

    -- Valores previstos: desconta de novo o já gasto na categoria/mês atuais.
    -- No lançamento aberto, um valor digitado vale como foi digitado.
    FOR r IN SELECT key::uuid AS id, value::numeric AS base FROM jsonb_each_text(v_prov_base)
    LOOP
      IF NOT (r.id = p_transaction_id AND v_amount IS NOT NULL) THEN
        UPDATE transactions t
        SET amount = ROUND(COALESCE(v_amount, r.base) - public.provision_spent(t.id), 2)
        WHERE t.id = r.id
          AND t.amount IS DISTINCT FROM ROUND(COALESCE(v_amount, r.base) - public.provision_spent(t.id), 2);
      END IF;
    END LOOP;

    -- O principal da série é o MODELO mostrado no Planejamento: acompanha a
    -- edição, sem mudar de status nem de mês.
    IF v_is_series AND p_scope <> 'current' AND v_parent_id IS NOT NULL AND v_parent_is_fixed IS TRUE THEN
      UPDATE transactions SET
        description = COALESCE((p_updates->>'description')::TEXT, description),
        amount = COALESCE(v_amount, amount),
        date = CASE WHEN v_new_date IS NULL THEN date
                    ELSE public.series_date(date, 0, extract(day FROM v_new_date)::int) END,
        type = COALESCE((p_updates->>'type')::transaction_type, type),
        category_id = COALESCE((p_updates->>'category_id')::UUID, category_id),
        account_id = COALESCE((p_updates->>'account_id')::UUID, account_id),
        updated_at = now()
      WHERE id = v_parent_id AND user_id = p_user_id AND status = 'pending';
    END IF;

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

-- -----------------------------------------------------------------------------
-- Edição pelo Planejamento
-- -----------------------------------------------------------------------------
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
  SELECT t.id, t.user_id, t.is_fixed, t.parent_transaction_id, t.category_id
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

NOTIFY pgrst, 'reload schema';

COMMIT;
