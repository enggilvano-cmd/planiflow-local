-- =============================================================================
-- Auditoria 2 (23/12/2026): mês da fatura gravado passa a ser confiável
--
-- O app recalculava o mês da fatura das despesas de cartão a partir do dia de
-- fechamento ATUAL. Mudar o fechamento do cartão movia o histórico de fatura.
-- Agora o app usa o invoice_month gravado. Para isso ele precisa estar sempre
-- certo, e o banco passa a mantê-lo para as despesas de cartão não manuais
-- (invoice_month_overridden = false):
--   - INSERT sem mês: calcula
--   - UPDATE que muda data ou conta (ou deixa o mês vazio): recalcula
-- Manuais (overridden) e pagamentos/estornos (receitas) não são tocados.
-- O cálculo é o mesmo de calculateInvoiceMonthByDue (src/lib/dateUtils.ts).
-- Idempotente.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.calc_invoice_month(p_date date, p_closing_day integer, p_due_day integer)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_date IS NULL THEN NULL
    WHEN p_closing_day IS NULL THEN to_char(p_date, 'YYYY-MM')
    ELSE to_char(
      date_trunc('month', p_date)
      -- compra depois do fechamento entra no ciclo seguinte
      + CASE WHEN extract(day FROM p_date) > p_closing_day THEN interval '1 month' ELSE interval '0' END
      -- vencimento antes do dia de fechamento cai no mês seguinte ao fechamento
      + CASE WHEN COALESCE(p_due_day, 1) < p_closing_day THEN interval '1 month' ELSE interval '0' END,
      'YYYY-MM')
  END;
$$;

CREATE OR REPLACE FUNCTION public.set_transaction_invoice_month()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_acc record;
BEGIN
  IF current_setting('planiflow.restoring', true) = 'on' THEN RETURN NEW; END IF;
  IF COALESCE(NEW.invoice_month_overridden, false) OR NEW.type <> 'expense' THEN RETURN NEW; END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.invoice_month IS NOT NULL THEN RETURN NEW; END IF;  -- o app já calculou
  ELSIF NEW.invoice_month IS NOT NULL
        AND NEW.date IS NOT DISTINCT FROM OLD.date
        AND NEW.account_id IS NOT DISTINCT FROM OLD.account_id THEN
    RETURN NEW;
  END IF;

  SELECT type, closing_date, due_date INTO v_acc FROM accounts WHERE id = NEW.account_id;
  IF NOT FOUND OR v_acc.type <> 'credit' THEN
    -- saiu do cartão: mês de fatura não se aplica
    IF TG_OP = 'UPDATE' THEN NEW.invoice_month := NULL; END IF;
    RETURN NEW;
  END IF;

  NEW.invoice_month := public.calc_invoice_month(NEW.date, v_acc.closing_date, v_acc.due_date);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_set_transaction_invoice_month ON public.transactions;
CREATE TRIGGER trg_set_transaction_invoice_month
  BEFORE INSERT OR UPDATE OF date, account_id, invoice_month, invoice_month_overridden, type
  ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION public.set_transaction_invoice_month();

-- Despesas de cartão não manuais ainda sem mês gravado
UPDATE public.transactions t
SET invoice_month = public.calc_invoice_month(t.date, a.closing_date, a.due_date)
FROM public.accounts a
WHERE a.id = t.account_id
  AND a.type = 'credit'
  AND t.type = 'expense'
  AND t.invoice_month IS NULL
  AND NOT COALESCE(t.invoice_month_overridden, false);

COMMIT;
