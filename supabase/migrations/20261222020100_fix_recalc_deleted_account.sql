-- =============================================================================
-- Correção: apagar conta usada em transferências falhava (regressão do
-- 20261221200000_security_hardening)
--
-- Sintoma: usuário apaga uma conta que tem transferências -> erro
-- "Unauthorized access to account" e nada é apagado.
--
-- Causa: apagar a conta apaga em cascata as transações dela; o gatilho
-- handle_transfer_delete recalcula o saldo de OLD.account_id — a própria conta
-- que está sendo apagada. A checagem injetada pelo hardening exigia que a conta
-- EXISTISSE e fosse do usuário; como ela já não existe, recusava.
--
-- Correção: recusar só quando a conta EXISTE e é de OUTRO usuário. Conta
-- inexistente não tem nada a proteger e o recálculo vira um no-op (os UPDATEs
-- não encontram linha). A proteção entre usuários fica igual.
--
-- Edita a checagem no corpo ATUAL da função (como o hardening a inseriu).
-- Idempotente.
-- =============================================================================

BEGIN;

DO $do$
DECLARE
  v_def text;
  v_new text;
  v_old_check text := 'NOT EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = p_account_id AND a.user_id = auth.uid())';
  v_new_check text := 'EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = p_account_id AND a.user_id IS DISTINCT FROM auth.uid())';
BEGIN
  v_def := pg_get_functiondef('public.recalculate_account_balance(uuid,integer)'::regprocedure);

  IF position(v_new_check IN v_def) > 0 THEN
    RAISE NOTICE 'recalculate_account_balance já corrigida';
    RETURN;
  END IF;
  IF position(v_old_check IN v_def) = 0 THEN
    RAISE EXCEPTION 'Checagem do hardening não encontrada em recalculate_account_balance - migração abortada (verifique a função manualmente)';
  END IF;

  v_new := replace(v_def, v_old_check, v_new_check);
  EXECUTE v_new;
  RAISE NOTICE 'recalculate_account_balance corrigida';
END;
$do$;

COMMIT;
