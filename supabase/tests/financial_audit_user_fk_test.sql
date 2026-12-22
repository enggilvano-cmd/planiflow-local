-- =============================================================================
-- Testes da migração 20261222070000_financial_audit_user_fk.sql (banco DESCARTÁVEL)
-- Rodar ANTES da migração: prepara órfãos; depois aplicar a migração; depois
-- rodar a seção "pós" (este arquivo faz tudo, aplicando a migração via \i).
-- Uso: psql -v mig=/caminho/da/migracao.sql -f este_arquivo
-- =============================================================================
\set ON_ERROR_STOP 1

INSERT INTO auth.users(id,email) VALUES
  ('aaaaaaaa-0000-0000-0000-0000000000a1','a@x'),
  ('bbbbbbbb-0000-0000-0000-0000000000b2','b@x') ON CONFLICT DO NOTHING;

-- 2 linhas de usuário existente, 3 de usuário que não existe (órfãs)
INSERT INTO financial_audit(user_id, action, table_name, record_id) VALUES
  ('aaaaaaaa-0000-0000-0000-0000000000a1','insert','transactions',gen_random_uuid()),
  ('bbbbbbbb-0000-0000-0000-0000000000b2','balance_recalc','accounts',gen_random_uuid()),
  ('99999999-0000-0000-0000-000000000099','insert','transactions',gen_random_uuid()),
  ('99999999-0000-0000-0000-000000000099','delete','transactions',gen_random_uuid()),
  ('88888888-0000-0000-0000-000000000088','balance_recalc','accounts',gen_random_uuid());

\i :mig
\echo '--- 2ª aplicação (idempotência)'
\i :mig

DO $$
BEGIN
  IF (SELECT count(*) FROM financial_audit) <> 2 THEN
    RAISE EXCEPTION 'FALHA 1: órfãs não removidas (ou válidas removidas): % linhas', (SELECT count(*) FROM financial_audit);
  END IF;
  RAISE NOTICE 'OK 1 (órfãs removidas, válidas mantidas)';

  BEGIN
    INSERT INTO financial_audit(user_id, action, table_name, record_id)
    VALUES ('77777777-0000-0000-0000-000000000077','insert','transactions',gen_random_uuid());
    RAISE EXCEPTION 'FALHA 2: aceitou usuário inexistente';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'OK 2 (FK recusa usuário inexistente)';
  END;

  DELETE FROM auth.users WHERE id = 'bbbbbbbb-0000-0000-0000-0000000000b2';
  IF EXISTS (SELECT 1 FROM financial_audit WHERE user_id = 'bbbbbbbb-0000-0000-0000-0000000000b2') THEN
    RAISE EXCEPTION 'FALHA 3: cascata não apagou a auditoria do usuário excluído';
  END IF;
  IF (SELECT count(*) FROM financial_audit) <> 1 THEN RAISE EXCEPTION 'FALHA 3b'; END IF;
  RAISE NOTICE 'OK 3 (excluir usuário apaga a auditoria dele)';
END $$;

\echo 'TODOS OS TESTES PASSARAM'
