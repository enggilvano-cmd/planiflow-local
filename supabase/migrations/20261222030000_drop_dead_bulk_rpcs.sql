-- =============================================================================
-- Remove funções de importação em lote mortas e quebradas (auditoria, item 10)
--
-- bulk_create_transactions(uuid, jsonb) e bulk_create_transfers(uuid, jsonb):
--   - nenhuma referência no app, nas Edge Functions, em scripts, em outras
--     funções, views ou jobs (verificado em 2026-12-22);
--   - falham em 100% das chamadas (verificado em banco descartável):
--       valor com centavos -> invalid input syntax for type bigint ("10.55")
--       valor inteiro      -> record "tx_record"/"tf_record" is not assigned yet
--     ou seja, nunca gravaram uma linha;
--   - eram SECURITY DEFINER executáveis por `authenticated`: superfície sem uso.
--
-- A importação do app usa atomic_create_transaction(_idem) / atomic-transaction.
-- Backup da definição do servidor: backups/bulk-rpcs-antes-remocao-20261222.sql
-- Idempotente.
-- =============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.bulk_create_transactions(uuid, jsonb);
DROP FUNCTION IF EXISTS public.bulk_create_transfers(uuid, jsonb);

NOTIFY pgrst, 'reload schema';

COMMIT;
