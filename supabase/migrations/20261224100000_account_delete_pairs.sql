-- =============================================================================
-- Excluir conta sem deixar transferências/pagamentos "pela metade"
--
-- Antes: apagar a conta apagava em cascata os lançamentos dela
-- (transactions.account_id ON DELETE CASCADE). O gatilho handle_transfer_delete,
-- que apaga o outro lado de uma transferência, sai cedo quando
-- pg_trigger_depth() > 1 — e numa cascata ele sempre roda dentro do gatilho da
-- chave estrangeira. Resultado: a outra conta ficava com a entrada da
-- transferência sem origem (ex.: +R$ 300 vindos de uma conta que não existe).
--
-- Agora:
-- 1. Gatilho BEFORE DELETE em accounts apaga, nas OUTRAS contas, os lançamentos
--    ligados aos desta conta (outro lado de transferências e de pagamentos de
--    fatura, e saídas com destino nesta conta) e recalcula o saldo delas.
--    Vale para qualquer caminho de exclusão (tela, fila offline, API).
-- 2. account_deletion_preview(): quantos lançamentos a conta tem e quantos
--    ligados em outras contas serão removidos (e em quais contas), para o app
--    avisar antes de confirmar.
-- 3. Remove a trava de concorrência (account_locks) da conta excluída e limpa
--    as sobras de exclusões antigas (a tabela não tem chave estrangeira).
-- Restauração de backup (planiflow.restoring = on) não é afetada.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.handle_account_delete_pairs()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_acc uuid;
BEGIN
  IF current_setting('planiflow.restoring', true) = 'on' THEN
    RETURN OLD;
  END IF;

  FOR v_acc IN
    WITH own AS (
      SELECT id, linked_transaction_id FROM transactions WHERE account_id = OLD.id
    ), gone AS (
      DELETE FROM transactions t
      WHERE t.account_id <> OLD.id
        AND t.user_id = OLD.user_id
        AND (
          t.linked_transaction_id IN (SELECT id FROM own)                 -- entrada/pagamento ligado a um lançamento desta conta
          OR t.id IN (SELECT linked_transaction_id FROM own WHERE linked_transaction_id IS NOT NULL) -- lado ligado de um lançamento desta conta
          OR t.to_account_id = OLD.id                                      -- saída com destino nesta conta
        )
      RETURNING t.account_id
    )
    SELECT DISTINCT account_id FROM gone
  LOOP
    PERFORM public.recalculate_account_balance(v_acc);
  END LOOP;

  -- Trava de concorrência da conta (account_locks não tem chave estrangeira)
  DELETE FROM account_locks WHERE account_id = OLD.id;

  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_account_delete_pairs() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_account_delete_pairs ON public.accounts;
CREATE TRIGGER trg_account_delete_pairs
  BEFORE DELETE ON public.accounts
  FOR EACH ROW EXECUTE FUNCTION public.handle_account_delete_pairs();

-- Prévia para o aviso do app (SECURITY INVOKER: só enxerga o que a RLS deixa)
CREATE OR REPLACE FUNCTION public.account_deletion_preview(p_account_id uuid)
RETURNS TABLE (own_count integer, linked_count integer, linked_accounts text[])
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH own AS (
    SELECT id, linked_transaction_id FROM transactions WHERE account_id = p_account_id
  ), linked AS (
    SELECT t.id, t.account_id FROM transactions t
    WHERE t.account_id <> p_account_id
      AND (
        t.linked_transaction_id IN (SELECT id FROM own)
        OR t.id IN (SELECT linked_transaction_id FROM own WHERE linked_transaction_id IS NOT NULL)
        OR t.to_account_id = p_account_id
      )
  )
  SELECT
    (SELECT count(*) FROM own)::integer,
    (SELECT count(*) FROM linked)::integer,
    coalesce((SELECT array_agg(DISTINCT a.name ORDER BY a.name) FROM linked l JOIN accounts a ON a.id = l.account_id), ARRAY[]::text[]);
$$;

-- Sobras de exclusões antigas
DELETE FROM public.account_locks l WHERE NOT EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = l.account_id);

REVOKE ALL ON FUNCTION public.account_deletion_preview(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.account_deletion_preview(uuid) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
