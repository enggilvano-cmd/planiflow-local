-- =============================================================================
-- profiles: usuário não pode mais inserir o próprio perfil (auditoria, item 16)
--
-- A política "Users can insert their own profile" (WITH CHECK auth.uid() = user_id)
-- deixava quem estivesse sem perfil criar um escolhendo is_active,
-- trial_expires_at e subscription_expires_at livremente (ex.: assinatura até 2099).
-- Situação possível se o gatilho de cadastro falhar — já aconteceu nesta
-- migração para o servidor próprio (on_auth_user_created estava ausente).
--
-- O app NUNCA insere perfis pelo cliente (verificado em 2026-12-22): o perfil é
-- criado pelo gatilho on_auth_user_created -> handle_new_user (SECURITY DEFINER,
-- não passa por RLS). Administradores continuam podendo inserir (política
-- "Admins can insert profiles"). Sem perfil, o app mostra "Perfil não
-- encontrado" com "Tentar novamente"/"Sair" (item 6).
--
-- Idempotente.
-- =============================================================================

BEGIN;

DROP POLICY IF EXISTS "Users can insert their own profile" ON public.profiles;

COMMIT;
