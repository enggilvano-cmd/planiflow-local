-- =============================================================================
-- Auditoria 2 (22/12/2026), limpeza (baixo)
--
-- - get_transactions_totals tinha 2 versões. O app chama a que tem
--   p_include_transfers; a antiga (12 parâmetros, ids uuid) não é usada e
--   arrisca ambiguidade na escolha da função pela API.
-- - transactions tinha políticas repetidas (mesma regra com dois nomes) para
--   DELETE, INSERT e UPDATE. Ficam as "Users can ..." (iguais). A de SELECT
--   ("Enable read access for user") é a única de leitura e é mantida.
-- Definições anteriores: backups/limpeza-totals-policies-antes-20261223.sql
-- Idempotente.
-- =============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.get_transactions_totals(uuid, text, text, text, text, text, uuid, uuid, text, text, boolean, boolean);

DROP POLICY IF EXISTS "Enable delete for user" ON public.transactions;
DROP POLICY IF EXISTS "Enable insert for authenticated users" ON public.transactions;
DROP POLICY IF EXISTS "Enable update for user" ON public.transactions;

-- Garantia: as equivalentes continuam existindo
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='transactions' AND cmd='DELETE')
     OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='transactions' AND cmd='INSERT')
     OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='transactions' AND cmd='UPDATE')
     OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='transactions' AND cmd='SELECT') THEN
    RAISE EXCEPTION 'transactions ficaria sem política para alguma operação - abortado';
  END IF;
  IF to_regprocedure('public.get_transactions_totals(uuid,text,text,text,text,text,boolean,boolean,date,date,text,text,boolean)') IS NULL THEN
    RAISE EXCEPTION 'versão em uso de get_transactions_totals não encontrada - abortado';
  END IF;
END $$;

COMMIT;
