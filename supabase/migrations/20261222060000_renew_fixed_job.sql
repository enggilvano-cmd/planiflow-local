-- =============================================================================
-- Renovação anual dos lançamentos fixos: job no servidor (pg_cron)
--
-- Problema: a renovação (Edge Function renew-fixed-transactions) nunca rodou.
--   Na migração para o servidor próprio só os jobs de banco foram agendados;
--   os que chamam Edge Functions ficaram de fora. Resultado: em 22/12/2026,
--   nenhuma das 38 séries fixas tinha 2027 gerado.
--
-- Solução: mesma lógica da Edge Function (_shared/fixed-renewal.ts), em SQL,
-- agendada no pg_cron. Não depende de HTTP nem de guardar o CRON_SECRET no banco.
--
--   renew_fixed_transactions(p_year):
--     para cada principal de série fixa (is_fixed, sem pai, não transferência),
--     cria um filho PENDENTE para cada mês de p_year que ainda não tenha filho.
--     Pendentes não afetam saldo. IDEMPOTENTE: rodar 1 ou 10 vezes dá o mesmo
--     resultado. Dia do mês do principal, limitado ao último dia do mês (31 → 28/29/30).
--     Melhoria sobre a versão Edge: não cria filho no mês do próprio principal
--     nem antes dele (principal criado já no ano-alvo).
--
--   Job diário em dezembro, 07:00 UTC (04:00 em Brasília), gerando o ano
--   seguinte. Diário = se uma execução falhar, a próxima completa.
--
-- Compatível com o botão "Gerar 12 meses" (Planejamento): ele continua a partir
-- do último mês já gerado.
-- Idempotente.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.renew_fixed_transactions(p_year integer DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_year  integer := coalesce(p_year, extract(year FROM (now() AT TIME ZONE 'America/Sao_Paulo'))::int + 1);
  v_total integer;
BEGIN
  IF v_year < 2000 OR v_year > 2100 THEN
    RAISE EXCEPTION 'Ano inválido: %', v_year;
  END IF;

  WITH parents AS (
    SELECT t.id, t.user_id, t.description, t.amount, t.date, t.type, t.category_id,
           t.account_id, coalesce(t.is_provision, false) AS is_provision,
           extract(day FROM t.date)::int AS dom
    FROM public.transactions t
    WHERE t.is_fixed = true
      AND t.parent_transaction_id IS NULL
      AND t.type <> 'transfer'
  ),
  slots AS (
    SELECT p.*, make_date(v_year, m, 1) AS month_start
    FROM parents p
    CROSS JOIN generate_series(1, 12) AS m
  ),
  wanted AS (
    SELECT s.*,
           make_date(v_year, extract(month FROM s.month_start)::int,
                     least(s.dom, extract(day FROM (s.month_start + interval '1 month - 1 day'))::int)) AS due
    FROM slots s
    WHERE s.month_start > date_trunc('month', s.date)::date      -- só meses depois do principal
      AND NOT EXISTS (                                            -- mês ainda sem filho
        SELECT 1 FROM public.transactions c
        WHERE c.parent_transaction_id = s.id
          AND c.date >= s.month_start
          AND c.date <  (s.month_start + interval '1 month')::date
      )
  ),
  ins AS (
    INSERT INTO public.transactions
      (user_id, description, amount, date, type, category_id, account_id,
       status, is_fixed, is_provision, parent_transaction_id)
    SELECT user_id, description, amount, due, type, category_id, account_id,
           'pending', true, is_provision, id
    FROM wanted
    RETURNING 1
  )
  SELECT count(*)::int INTO v_total FROM ins;

  RETURN v_total;
END;
$$;

COMMENT ON FUNCTION public.renew_fixed_transactions(integer) IS
  'Gera os filhos pendentes dos lançamentos fixos para o ano informado (padrão: ano seguinte em Brasília). Idempotente. Uso interno (job pg_cron).';

-- Só o sistema executa (o app gera meses pelo botão de Planejamento)
REVOKE ALL ON FUNCTION public.renew_fixed_transactions(integer) FROM PUBLIC, anon, authenticated;

-- Agendamento: diário em dezembro, 07:00 UTC = 04:00 em Brasília
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'planiflow-renew-fixed-transactions';
SELECT cron.schedule('planiflow-renew-fixed-transactions', '0 7 * 12 *',
                     'SELECT public.renew_fixed_transactions()');

COMMIT;
