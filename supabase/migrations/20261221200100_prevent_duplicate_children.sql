-- =============================================================================
-- Impede lançamentos-filho duplicados (auditoria 2026-12-21)
--
-- RODAR SOMENTE DEPOIS da limpeza das duplicatas (scripts/cleanup-duplicates.mjs),
-- senão a criação do índice falha.
--
-- Chave: mesmo pai + mesma data + mesma parcela + mesmo mês de fatura.
-- (Parcelas importadas do cartão têm a mesma data e se diferenciam por
--  current_installment / invoice_month, por isso entram na chave.)
-- Vale só para pendentes: há 2 pares concluídos legítimos ("Simples Nacional").
-- =============================================================================

CREATE UNIQUE INDEX IF NOT EXISTS uq_transactions_pending_child
  ON public.transactions (
    parent_transaction_id,
    date,
    coalesce(current_installment, 0),
    coalesce(invoice_month, '')
  )
  WHERE parent_transaction_id IS NOT NULL
    AND status = 'pending';
