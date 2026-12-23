-- =============================================================================
-- Pagamento de fatura = movimentação entre contas (23/12/2026, pedido do usuário)
--
-- O pagamento de fatura grava um par vinculado: despesa na conta que paga e
-- receita no cartão (linked_transaction_id nos dois lados). Antes só a receita
-- ficava fora dos totais; a despesa contava, e a compra no cartão já tinha sido
-- contada como despesa. Agora os DOIS lados ficam fora de receitas/despesas,
-- como as transferências entre contas. Regra: lançamento vinculado não entra.
--
-- Os tipos gravados não mudam: a tela de faturas reconhece o pagamento como
-- receita no cartão, e saldos/faturas continuam iguais.
--
-- get_dashboard_metrics, get_transactions_totals:
--   NOT (type = 'income' AND linked_transaction_id IS NOT NULL)
--     -> linked_transaction_id IS NULL
-- get_transactions_totals, filtro "Transferências" (p_type = 'transfer'):
--   passa a incluir os pagamentos de fatura.
-- Idempotente.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  r record;
  v_def text;
  v_new text;
BEGIN
  FOR r IN
    SELECT p.oid, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('get_dashboard_metrics', 'get_transactions_totals')
  LOOP
    v_def := pg_get_functiondef(r.oid);
    v_new := replace(v_def,
      'AND NOT (t.type = ''income'' AND t.linked_transaction_id IS NOT NULL)',
      'AND t.linked_transaction_id IS NULL -- transferência ou pagamento de fatura');
    v_new := replace(v_new,
      'AND (p_type = ''all'' OR t.type::text = p_type)',
      'AND (p_type = ''all'' OR t.type::text = p_type OR (p_type = ''transfer'' AND t.linked_transaction_id IS NOT NULL))');
    IF v_new = v_def THEN
      IF v_def LIKE '%transferência ou pagamento de fatura%' THEN CONTINUE; END IF; -- já aplicada
      RAISE EXCEPTION 'Trecho esperado não encontrado em %', r.proname;
    END IF;
    EXECUTE v_new;
  END LOOP;
END $$;

COMMIT;
