-- =============================================================================
-- Restaura o gatilho de cadastro (perdido na migração Cloud -> self-hosted)
--
-- A função public.handle_new_user existia, mas o gatilho em auth.users não:
-- dumps do schema public não levam gatilhos do schema auth. Sem ele, novos
-- usuários ficavam sem perfil (profiles) e sem papel (user_roles 'trial').
-- Idempotente.
-- =============================================================================

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
