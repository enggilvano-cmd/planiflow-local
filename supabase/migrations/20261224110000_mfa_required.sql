-- =============================================================================
-- Verificação em duas etapas exigida pelo banco (não só pela tela)
--
-- Antes: o código era pedido só na tela de login. A sessão aberta com a senha
-- (nível aal1) já era válida; recarregar a página pulava a etapa e nenhuma
-- regra do banco exigia aal2 — a API lia e gravava tudo só com a senha.
--
-- Agora: quem tem fator verificado (auth.mfa_factors, status 'verified')
-- precisa de sessão aal2. A exigência entra em has_active_access(), a regra
-- única já usada:
--   - pelas políticas RESTRICTIVE de todas as tabelas de dados financeiros;
--   - por assert_user_access / validate_user_access (funções atomic_* e afins);
--   - pelo painel, totais e restauração de backup.
-- Quem não ativou a verificação não é afetado. service_role, cron e gatilhos
-- (sem auth.uid()) também não. Perfil, papéis e configurações seguem
-- legíveis em aal1 (a tela do código e a de conta desativada precisam deles).
-- Idempotente.
-- =============================================================================

BEGIN;

-- Sessão do próprio usuário ainda sem a segunda etapa?
CREATE OR REPLACE FUNCTION public.mfa_pending()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL
     AND coalesce(auth.jwt() ->> 'aal', 'aal1') <> 'aal2'
     AND EXISTS (
       SELECT 1 FROM auth.mfa_factors f
       WHERE f.user_id = auth.uid() AND f.status::text = 'verified'
     );
$$;

REVOKE ALL ON FUNCTION public.mfa_pending() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mfa_pending() TO authenticated, service_role;

-- Mesma regra de antes + segunda etapa concluída (quando ativada)
CREATE OR REPLACE FUNCTION public.has_active_access(p_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_user_id IS NOT NULL
     -- consultar outra conta: só admin ou chamada interna (sem usuário)
     AND (auth.uid() IS NULL OR p_user_id = auth.uid() OR public.is_admin(auth.uid()))
     AND COALESCE((SELECT is_active FROM public.profiles WHERE user_id = p_user_id), false)
     AND public.is_subscription_active(p_user_id)
     -- verificação em duas etapas: sessão aal2 para quem a ativou
     AND NOT public.mfa_pending();
$$;

-- Mensagem própria quando falta só o código (o app mostra a tela da 2ª etapa)
CREATE OR REPLACE FUNCTION public.assert_active_access()
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  -- Sem usuário (service_role, cron, gatilhos internos): não se aplica
  IF auth.uid() IS NULL THEN
    RETURN;
  END IF;
  IF public.mfa_pending() THEN
    RAISE EXCEPTION 'Two-factor verification required' USING ERRCODE = '42501';
  END IF;
  IF NOT public.has_active_access(auth.uid()) THEN
    RAISE EXCEPTION 'Account inactive or subscription expired' USING ERRCODE = '42501';
  END IF;
END;
$$;

COMMIT;

NOTIFY pgrst, 'reload schema';
