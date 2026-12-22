-- =============================================================================
-- financial_audit: remove a auditoria de usuários excluídos e cria o vínculo
-- com auth.users (exclusão em cascata)
--
-- Problema: financial_audit era a única tabela ligada a usuário sem chave
-- estrangeira para auth.users. Ao excluir um usuário, contas, transações,
-- categorias e perfil sumiam em cascata, mas a auditoria ficava: 2.574 linhas
-- de usuários inexistentes em 22/12/2026 (dados financeiros de quem saiu: LGPD).
--
-- Agora:
--   - apaga as linhas de usuários que não existem mais (sem backup, de propósito);
--   - FK financial_audit.user_id -> auth.users(id) ON DELETE CASCADE, igual a
--     transactions/accounts. Não surgem novos órfãos.
-- Idempotente.
-- =============================================================================

BEGIN;

DELETE FROM public.financial_audit f
WHERE NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = f.user_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'financial_audit_user_id_fkey'
      AND conrelid = 'public.financial_audit'::regclass
  ) THEN
    ALTER TABLE public.financial_audit
      ADD CONSTRAINT financial_audit_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
  END IF;
END $$;

-- Acelera a cascata ao excluir usuário (e as consultas por usuário)
CREATE INDEX IF NOT EXISTS idx_financial_audit_user_id ON public.financial_audit (user_id);

COMMIT;
