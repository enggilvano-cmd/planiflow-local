-- =============================================================================
-- Auditoria 2 (22/12/2026), itens 4 e 5
--
-- 4) Usuário comum não conseguia salvar o próprio nome: profiles só tem UPDATE
--    para admin (de propósito: papel/ativo/trial/assinatura são de segurança).
--    O app fazia UPDATE direto, o RLS filtrava 0 linhas SEM erro e a tela
--    dizia "Perfil atualizado com sucesso". Agora: update_own_profile, que só
--    mexe em full_name e sincroniza o e-mail a partir de auth.users (fonte
--    da verdade, já confirmado).
--
-- 5) Trocar o papel de um usuário eram 2 comandos soltos (apaga, depois insere).
--    Se o segundo falhasse, o usuário ficava sem papel; se o admin rebaixasse a
--    si mesmo, perdia o admin antes do insert (negado pelo RLS) e ficava
--    trancado fora. Agora: admin_set_user_role, numa transação, sem
--    auto-rebaixamento e sem deixar o sistema sem administrador.
-- Idempotente.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.update_own_profile(p_full_name text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_uid  uuid := auth.uid();
  v_name text := btrim(coalesce(p_full_name, ''));
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;
  IF length(v_name) = 0 OR length(v_name) > 120 THEN
    RAISE EXCEPTION 'O nome deve ter entre 1 e 120 caracteres' USING ERRCODE = '22023';
  END IF;

  UPDATE public.profiles p
  SET full_name = v_name,
      email = coalesce((SELECT u.email FROM auth.users u WHERE u.id = v_uid), p.email)
  WHERE p.user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Perfil não encontrado' USING ERRCODE = 'P0002';
  END IF;
END;
$$;

COMMENT ON FUNCTION public.update_own_profile(text) IS
  'Usuário altera o próprio nome (e o e-mail do perfil é sincronizado com auth.users). Não toca em papel, ativo, trial ou assinatura.';

REVOKE ALL ON FUNCTION public.update_own_profile(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_own_profile(text) TO authenticated;


CREATE OR REPLACE FUNCTION public.admin_set_user_role(p_user_id uuid, p_role user_role)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_old text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;
  IF NOT public.is_admin(v_uid) THEN
    RAISE EXCEPTION 'Apenas administradores podem alterar papéis' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_role IS NULL THEN
    RAISE EXCEPTION 'Usuário e papel são obrigatórios' USING ERRCODE = '22004';
  END IF;
  IF p_user_id = v_uid AND p_role <> 'admin' THEN
    RAISE EXCEPTION 'Você não pode remover o seu próprio papel de administrador' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'Usuário não encontrado' USING ERRCODE = 'P0002';
  END IF;

  -- Serializa trocas de papel concorrentes (checagem do último admin abaixo)
  PERFORM pg_advisory_xact_lock(hashtext('planiflow:user_roles'));

  SELECT string_agg(role::text, ',' ORDER BY role::text) INTO v_old
  FROM public.user_roles WHERE user_id = p_user_id;

  DELETE FROM public.user_roles WHERE user_id = p_user_id;
  INSERT INTO public.user_roles (user_id, role) VALUES (p_user_id, p_role);

  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE role = 'admin') THEN
    RAISE EXCEPTION 'O sistema precisa de pelo menos um administrador' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.audit_logs (user_id, action, resource_type, resource_id, old_values, new_values)
  VALUES (v_uid, 'user_role_updated', 'user_roles', p_user_id::text,
          jsonb_build_object('role', v_old), jsonb_build_object('role', p_role));
END;
$$;

COMMENT ON FUNCTION public.admin_set_user_role(uuid, user_role) IS
  'Admin troca o papel de um usuário numa transação (sem auto-rebaixamento, sem ficar sem admin) e registra em audit_logs.';

REVOKE ALL ON FUNCTION public.admin_set_user_role(uuid, user_role) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_user_role(uuid, user_role) TO authenticated;

COMMIT;
