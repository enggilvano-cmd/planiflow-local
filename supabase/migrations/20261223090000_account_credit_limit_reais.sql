-- =============================================================================
-- Limite das contas em REAIS (item 5b da auditoria 1)
--
-- accounts.limit_amount guarda CENTAVOS, enquanto balance e os valores das
-- transações estão em REAIS. A mistura obrigava conversões ×100/÷100 espalhadas
-- pelo app (e já causou bugs). Nova coluna credit_limit, em REAIS.
--
-- Transição sem janela de erro: o app publicado e o novo não trocam no mesmo
-- instante. Um gatilho mantém as duas colunas iguais:
--   - app antigo, backups antigos e operações offline gravam limit_amount
--   - app novo grava credit_limit
-- Quando o app novo estiver publicado, limit_amount pode ser removida
-- (migração separada, depois da confirmação).
-- Idempotente.
-- =============================================================================

BEGIN;

ALTER TABLE public.accounts ADD COLUMN IF NOT EXISTS credit_limit numeric(12,2);

COMMENT ON COLUMN public.accounts.credit_limit IS 'Limite (cartão ou cheque especial) em REAIS';
COMMENT ON COLUMN public.accounts.limit_amount IS 'OBSOLETA: limite em CENTAVOS, mantida em sincronia com credit_limit durante a transição';

CREATE OR REPLACE FUNCTION public.sync_account_credit_limit()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.credit_limit IS NOT NULL THEN
      NEW.limit_amount := round(NEW.credit_limit * 100);
    ELSIF NEW.limit_amount IS NOT NULL THEN
      NEW.credit_limit := round(NEW.limit_amount / 100.0, 2);
    END IF;
  ELSIF NEW.credit_limit IS DISTINCT FROM OLD.credit_limit THEN
    NEW.limit_amount := CASE WHEN NEW.credit_limit IS NULL THEN NULL ELSE round(NEW.credit_limit * 100) END;
  ELSIF NEW.limit_amount IS DISTINCT FROM OLD.limit_amount THEN
    NEW.credit_limit := CASE WHEN NEW.limit_amount IS NULL THEN NULL ELSE round(NEW.limit_amount / 100.0, 2) END;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_account_credit_limit ON public.accounts;
CREATE TRIGGER trg_sync_account_credit_limit
  BEFORE INSERT OR UPDATE OF limit_amount, credit_limit ON public.accounts
  FOR EACH ROW EXECUTE FUNCTION public.sync_account_credit_limit();

UPDATE public.accounts
SET credit_limit = round(limit_amount / 100.0, 2)
WHERE limit_amount IS NOT NULL
  AND credit_limit IS DISTINCT FROM round(limit_amount / 100.0, 2);

COMMIT;
