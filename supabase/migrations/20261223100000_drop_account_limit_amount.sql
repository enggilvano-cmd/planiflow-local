-- =============================================================================
-- Remove accounts.limit_amount (limite em CENTAVOS)
--
-- Segunda etapa de 20261223090000_account_credit_limit_reais.sql. O app
-- publicado já lê e grava só credit_limit (REAIS), então a coluna antiga e o
-- gatilho que mantinha as duas iguais saem.
--
-- restore_user_backup passa a gravar credit_limit. Backups antigos trazem só
-- limit_amount (centavos) e são convertidos na restauração (÷100); quando o
-- backup traz as duas colunas, vale credit_limit.
--
-- A função é alterada sobre a definição ATUAL do banco (que já recebeu
-- assert_active_access em 20261223060000), conferindo que cada trecho existe.
-- Idempotente.
-- =============================================================================

BEGIN;

DO $mig$
DECLARE
  v_def text;
  v_new text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO v_def
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'restore_user_backup';

  IF v_def IS NULL THEN
    RAISE EXCEPTION 'restore_user_backup não encontrada';
  END IF;

  IF position('limit_amount' IN v_def) > 0 AND position('credit_limit' IN v_def) = 0 THEN
    v_new := replace(v_def,
      'balance, limit_amount, due_date',
      'balance, credit_limit, due_date');
    v_new := replace(v_new,
      '(a.j->>''limit_amount'')::numeric,',
      'coalesce((a.j->>''credit_limit'')::numeric, round((a.j->>''limit_amount'')::numeric / 100.0, 2)), -- backups antigos: centavos');
    IF v_new = v_def OR position('balance, credit_limit, due_date' IN v_new) = 0
       OR position('round((a.j->>''limit_amount'')::numeric / 100.0, 2)' IN v_new) = 0 THEN
      RAISE EXCEPTION 'restore_user_backup: trecho do limite não encontrado, ajuste manual necessário';
    END IF;
    EXECUTE v_new;
  END IF;
END
$mig$;

DROP TRIGGER IF EXISTS trg_sync_account_credit_limit ON public.accounts;
DROP FUNCTION IF EXISTS public.sync_account_credit_limit();
ALTER TABLE public.accounts DROP COLUMN IF EXISTS limit_amount;

COMMENT ON COLUMN public.accounts.credit_limit IS 'Limite (cartão ou cheque especial) em REAIS';

COMMIT;
