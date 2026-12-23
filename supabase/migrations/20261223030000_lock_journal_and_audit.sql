-- =============================================================================
-- Auditoria 2 (22/12/2026), itens 9 e 10
--
-- 9) migrate_existing_transactions_to_journal roda com privilégios totais
--    (SECURITY DEFINER) sobre as transações de TODOS os usuários e podia ser
--    chamada por qualquer um, inclusive sem login (anon). É ferramenta de
--    manutenção: só service_role/postgres. As funções de conferência contábil
--    por transação também deixam de ser públicas para anon.
--
-- 10) audit_logs: o INSERT só exigia estar logado, então um usuário podia
--     gravar registros em nome de OUTRO (user_id qualquer) — e audit_logs é
--     usado para restaurar provisões expiradas. Agora user_id = auth.uid().
--     As funções do sistema (SECURITY DEFINER) continuam gravando normalmente.
--     Também: o usuário passa a ver os PRÓPRIOS registros (a tela de perfil
--     mostrava "atividades recentes" sempre vazia para quem não é admin).
-- Idempotente.
-- =============================================================================

BEGIN;

-- 9 ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.migrate_existing_transactions_to_journal() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.migrate_existing_transactions_to_journal() TO service_role;

REVOKE ALL ON FUNCTION public.create_journal_entries_for_transaction(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.validate_double_entry(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.verify_journal_entries_balance(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_journal_entries_for_transaction(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.validate_double_entry(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.verify_journal_entries_balance(uuid) TO authenticated, service_role;

-- 10 --------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users can insert audit logs" ON public.audit_logs;
CREATE POLICY "Users can insert audit logs" ON public.audit_logs
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can view their own audit logs" ON public.audit_logs;
CREATE POLICY "Users can view their own audit logs" ON public.audit_logs
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

COMMIT;
