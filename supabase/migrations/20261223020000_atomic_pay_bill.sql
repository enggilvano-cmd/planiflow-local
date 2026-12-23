-- =============================================================================
-- Auditoria 2 (22/12/2026), item 8: pagamento de fatura ATÔMICO
--
-- Antes, a Edge Function atomic-pay-bill (apesar do nome) fazia 4 a 6 chamadas
-- separadas: insere a saída da conta, insere a entrada no cartão, vincula as
-- duas, grava lançamentos contábeis e recalcula cada saldo. Uma falha no meio
-- deixava estado parcial (a "compensação" — apagar a saída — não era conferida)
-- e os saldos podiam ficar desatualizados até o próximo recálculo.
--
-- Agora atomic_pay_bill faz tudo numa transação. A idempotência continua com
-- os IDs fixos que a Edge Function deriva do client_id (saída = client_id,
-- entrada = derivado): num reenvio, o já gravado é devolvido sem duplicar.
-- Idempotente.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.atomic_pay_bill(
  p_user_id           uuid,
  p_credit_account_id uuid,
  p_debit_account_id  uuid,
  p_amount            numeric,
  p_payment_date      date,
  p_description       text DEFAULT NULL,
  p_invoice_month     text DEFAULT NULL,
  p_debit_id          uuid DEFAULT NULL,
  p_credit_id         uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
#variable_conflict use_column
DECLARE
  v_amount    numeric := abs(p_amount);
  v_credit    record;
  v_debit     record;
  v_debit_tx  transactions%ROWTYPE;
  v_credit_tx transactions%ROWTYPE;
  v_replayed  boolean := false;
  v_credit_new boolean := false;
  v_liab      uuid;
  v_asset     uuid;
  v_debit_bal record;
  v_credit_bal record;
BEGIN
  PERFORM public.assert_user_access(p_user_id);

  IF p_amount IS NULL OR v_amount = 0 THEN
    RAISE EXCEPTION 'O valor do pagamento deve ser maior que zero' USING ERRCODE = '22023';
  END IF;
  IF p_payment_date IS NULL THEN
    RAISE EXCEPTION 'Data do pagamento obrigatória' USING ERRCODE = '22004';
  END IF;
  IF p_invoice_month IS NOT NULL AND p_invoice_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'Mês da fatura inválido (use AAAA-MM)' USING ERRCODE = '22023';
  END IF;
  IF p_credit_account_id IS NOT DISTINCT FROM p_debit_account_id THEN
    RAISE EXCEPTION 'A conta de pagamento deve ser diferente do cartão' USING ERRCODE = '22023';
  END IF;
  IF public.is_period_locked(p_user_id, p_payment_date) THEN
    RAISE EXCEPTION 'Period is locked' USING ERRCODE = '42501';
  END IF;

  SELECT id, type, name INTO v_credit FROM accounts WHERE id = p_credit_account_id AND user_id = p_user_id;
  SELECT id, type, name INTO v_debit  FROM accounts WHERE id = p_debit_account_id  AND user_id = p_user_id;
  IF v_credit.id IS NULL OR v_debit.id IS NULL THEN
    RAISE EXCEPTION 'Invalid accounts' USING ERRCODE = '22023';
  END IF;
  IF v_credit.type <> 'credit' THEN
    RAISE EXCEPTION 'A conta paga precisa ser um cartão de crédito' USING ERRCODE = '22023';
  END IF;

  -- Reenvio (mesmo client_id): reaproveita o que já foi gravado
  IF p_debit_id IS NOT NULL THEN
    SELECT * INTO v_debit_tx FROM transactions WHERE id = p_debit_id AND user_id = p_user_id;
  END IF;
  IF p_credit_id IS NOT NULL THEN
    SELECT * INTO v_credit_tx FROM transactions WHERE id = p_credit_id AND user_id = p_user_id;
  END IF;
  -- O ID já existir só vale como reenvio se for MESMO este pagamento
  IF v_debit_tx.id IS NOT NULL
     AND (v_debit_tx.account_id <> p_debit_account_id OR v_debit_tx.type <> 'expense') THEN
    RAISE EXCEPTION 'Chave de idempotência já usada por outro lançamento' USING ERRCODE = '23505';
  END IF;
  IF v_credit_tx.id IS NOT NULL
     AND (v_credit_tx.account_id <> p_credit_account_id OR v_credit_tx.type <> 'income') THEN
    RAISE EXCEPTION 'Chave de idempotência já usada por outro lançamento' USING ERRCODE = '23505';
  END IF;
  v_replayed := v_debit_tx.id IS NOT NULL AND v_credit_tx.id IS NOT NULL;

  -- 1) Saída da conta que paga (despesa, valor negativo)
  IF v_debit_tx.id IS NULL THEN
    INSERT INTO transactions (id, user_id, description, amount, date, type, category_id, account_id, status)
    VALUES (coalesce(p_debit_id, gen_random_uuid()), p_user_id,
            coalesce(nullif(btrim(p_description), ''), 'Pagamento Fatura ' || v_credit.name),
            -v_amount, p_payment_date, 'expense', NULL, p_debit_account_id, 'completed')
    RETURNING * INTO v_debit_tx;
  END IF;

  -- 2) Entrada no cartão (receita, valor positivo: reduz a dívida)
  IF v_credit_tx.id IS NULL THEN
    INSERT INTO transactions (id, user_id, description, amount, date, type, category_id, account_id, status,
                              linked_transaction_id, invoice_month, invoice_month_overridden)
    VALUES (coalesce(p_credit_id, gen_random_uuid()), p_user_id,
            coalesce(nullif(btrim(p_description), ''), 'Pagamento Recebido de ' || v_debit.name),
            v_amount, p_payment_date, 'income', NULL, p_credit_account_id, 'completed',
            v_debit_tx.id, p_invoice_month, p_invoice_month IS NOT NULL)
    RETURNING * INTO v_credit_tx;
    v_credit_new := true;
  END IF;

  -- 3) Vínculo de volta
  UPDATE transactions SET linked_transaction_id = v_credit_tx.id
  WHERE id = v_debit_tx.id AND linked_transaction_id IS DISTINCT FROM v_credit_tx.id
  RETURNING * INTO v_debit_tx;
  IF NOT FOUND THEN
    SELECT * INTO v_debit_tx FROM transactions WHERE id = v_debit_tx.id;
  END IF;

  -- 4) Lançamentos contábeis (só quando a entrada foi gravada agora)
  IF v_credit_new THEN
    SELECT id INTO v_liab FROM chart_of_accounts WHERE user_id = p_user_id AND code = '2.01.01' LIMIT 1;
    SELECT id INTO v_asset FROM chart_of_accounts
    WHERE user_id = p_user_id
      AND code = CASE v_debit.type::text WHEN 'checking' THEN '1.01.02' WHEN 'savings' THEN '1.01.03'
                                   WHEN 'investment' THEN '1.01.04' ELSE NULL END
    LIMIT 1;
    IF v_asset IS NULL THEN
      SELECT id INTO v_asset FROM chart_of_accounts
      WHERE user_id = p_user_id AND code LIKE '1.01.%' ORDER BY code LIMIT 1;
    END IF;
    IF v_liab IS NOT NULL AND v_asset IS NOT NULL THEN
      INSERT INTO journal_entries (user_id, transaction_id, account_id, entry_type, amount, description, entry_date)
      VALUES (p_user_id, v_credit_tx.id, v_liab,  'debit',  v_amount, v_credit_tx.description, p_payment_date),
             (p_user_id, v_debit_tx.id,  v_asset, 'credit', v_amount, v_debit_tx.description,  p_payment_date);
    END IF;
  END IF;

  -- 5) Saldos
  SELECT * INTO v_debit_bal  FROM public.recalculate_account_balance(p_debit_account_id);
  SELECT * INTO v_credit_bal FROM public.recalculate_account_balance(p_credit_account_id);
  IF NOT coalesce(v_debit_bal.success, false) OR NOT coalesce(v_credit_bal.success, false) THEN
    RAISE EXCEPTION 'Falha ao recalcular saldos: %', coalesce(v_debit_bal.error_message, v_credit_bal.error_message);
  END IF;

  RETURN jsonb_build_object(
    'debit_tx', to_jsonb(v_debit_tx),
    'credit_tx', to_jsonb(v_credit_tx),
    'debit_balance', to_jsonb(v_debit_bal),
    'credit_balance', to_jsonb(v_credit_bal),
    'replayed', v_replayed
  );
END;
$$;

COMMENT ON FUNCTION public.atomic_pay_bill(uuid, uuid, uuid, numeric, date, text, text, uuid, uuid) IS
  'Pagamento de fatura numa transação: saída da conta + entrada no cartão vinculadas, contabilidade e saldos. Idempotente pelos IDs (p_debit_id/p_credit_id).';

REVOKE ALL ON FUNCTION public.atomic_pay_bill(uuid, uuid, uuid, numeric, date, text, text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.atomic_pay_bill(uuid, uuid, uuid, numeric, date, text, text, uuid, uuid) TO authenticated;

COMMIT;
