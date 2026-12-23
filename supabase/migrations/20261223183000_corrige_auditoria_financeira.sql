-- Corrige a auditoria financeira
--
-- 1. Religa a auditoria de public.transactions, parada desde 2025-12-12
--    (a função existia, mas nenhum gatilho a chamava).
-- 2. Ignora edições que só mudam updated_at.
-- 3. Não grava auditoria quando o usuário já foi excluído, para a exclusão
--    em cascata não falhar na chave estrangeira financial_audit.user_id.
-- 4. recalculate_account_balance passa a auditar só quando o saldo muda,
--    e grava também o saldo anterior. O cálculo do saldo não foi alterado.
--
-- Pode ser executada mais de uma vez. Não apaga nem altera dados existentes.

CREATE OR REPLACE FUNCTION public.audit_transaction_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_before NUMERIC;
  v_after NUMERIC;
BEGIN
  IF TG_OP = 'UPDATE'
     AND to_jsonb(OLD) - 'updated_at' = to_jsonb(NEW) - 'updated_at' THEN
    RETURN NEW;
  END IF;

  -- Usuário sendo excluído: não há mais a quem vincular a auditoria
  IF TG_OP = 'DELETE'
     AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id = OLD.user_id) THEN
    RETURN OLD;
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT balance INTO v_after FROM public.accounts WHERE id = NEW.account_id;
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT balance INTO v_before FROM public.accounts WHERE id = OLD.account_id;
  END IF;

  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.financial_audit
      (user_id, action, table_name, record_id, new_values, balance_after, created_by)
    VALUES
      (NEW.user_id, 'insert', 'transactions', NEW.id, to_jsonb(NEW), v_after, auth.uid());
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    INSERT INTO public.financial_audit
      (user_id, action, table_name, record_id, old_values, new_values,
       balance_before, balance_after, created_by)
    VALUES
      (NEW.user_id, 'update', 'transactions', NEW.id, to_jsonb(OLD), to_jsonb(NEW),
       v_before, v_after, auth.uid());
    RETURN NEW;
  END IF;

  INSERT INTO public.financial_audit
    (user_id, action, table_name, record_id, old_values, balance_before, created_by)
  VALUES
    (OLD.user_id, 'delete', 'transactions', OLD.id, to_jsonb(OLD), v_before, auth.uid());
  RETURN OLD;
END;
$function$;

CREATE OR REPLACE FUNCTION public.recalculate_account_balance(
  p_account_id uuid,
  p_expected_version integer DEFAULT NULL::integer
)
RETURNS TABLE(new_balance numeric, new_version integer, success boolean, error_message text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_current_version INTEGER;
  v_calculated_balance NUMERIC;
  v_new_version INTEGER;
  v_old_balance NUMERIC;
BEGIN
  -- [security_hardening 2026-12-21]
  IF auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.accounts a
    WHERE a.id = p_account_id AND a.user_id IS DISTINCT FROM auth.uid()
  ) THEN
    RAISE EXCEPTION 'Unauthorized access to account' USING ERRCODE = '42501';
  END IF;
  IF auth.uid() IS NULL AND coalesce(auth.role(), '') IN ('anon', 'authenticated') THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;

  -- Adquirir lock na linha da conta
  SELECT version INTO v_current_version
  FROM public.account_locks
  WHERE account_id = p_account_id
  FOR UPDATE;

  -- Verificar versão se fornecida (optimistic locking)
  IF p_expected_version IS NOT NULL AND v_current_version != p_expected_version THEN
    RETURN QUERY SELECT NULL::NUMERIC, v_current_version, false,
      'Version mismatch - account was modified';
    RETURN;
  END IF;

  SELECT a.balance INTO v_old_balance
  FROM public.accounts a
  WHERE a.id = p_account_id;

  -- amount já vem com sinal correto do insert, basta somar
  SELECT COALESCE(SUM(t.amount), 0) INTO v_calculated_balance
  FROM public.transactions t
  WHERE t.account_id = p_account_id
    AND t.status = 'completed';

  UPDATE public.accounts
  SET balance = v_calculated_balance,
      updated_at = now()
  WHERE id = p_account_id;

  v_new_version := v_current_version + 1;

  UPDATE public.account_locks
  SET version = v_new_version,
      updated_at = now()
  WHERE account_id = p_account_id;

  -- Auditar só quando o saldo muda
  IF v_old_balance IS DISTINCT FROM v_calculated_balance THEN
    INSERT INTO public.financial_audit
      (user_id, action, table_name, record_id, balance_before, balance_after, created_by)
    SELECT a.user_id, 'balance_recalc', 'accounts', p_account_id,
           v_old_balance, v_calculated_balance, auth.uid()
    FROM public.accounts a
    WHERE a.id = p_account_id;
  END IF;

  RETURN QUERY SELECT v_calculated_balance, v_new_version, true, NULL::TEXT;
END;
$function$;

DROP TRIGGER IF EXISTS trg_audit_transaction_changes ON public.transactions;
CREATE TRIGGER trg_audit_transaction_changes
AFTER INSERT OR UPDATE OR DELETE ON public.transactions
FOR EACH ROW EXECUTE FUNCTION public.audit_transaction_changes();
