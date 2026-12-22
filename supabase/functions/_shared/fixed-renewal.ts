// deno-lint-ignore-file no-explicit-any
/**
 * Geração IDEMPOTENTE dos lançamentos fixos de um ano.
 *
 * Para cada lançamento fixo principal (is_fixed = true, sem pai, não transferência),
 * cria um filho pendente para cada mês do ano-alvo que AINDA NÃO tenha filho.
 * Rodar 1 ou 10 vezes produz o mesmo resultado (antes, cada execução duplicava
 * os 12 meses — origem das ~9.700 duplicatas de 2027).
 *
 * Datas calculadas em aritmética pura de calendário (sem fuso), a partir do
 * texto 'YYYY-MM-DD', para não deslocar o dia.
 */

interface FixedParent {
  id: string;
  user_id: string;
  description: string;
  amount: number;
  date: string;
  type: 'income' | 'expense';
  category_id: string | null;
  account_id: string;
  is_provision?: boolean | null;
}

export interface RenewalResult {
  year: number;
  parents: number;
  generated: number;
  skippedExisting: number;
  errors: number;
}

const CHUNK = 200;

export function lastDayOfMonth(year: number, month1to12: number): number {
  return new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
}

export function monthlyDate(year: number, month1to12: number, dayOfMonth: number): string {
  const day = Math.min(dayOfMonth, lastDayOfMonth(year, month1to12));
  return `${year}-${String(month1to12).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export async function renewFixedTransactionsForYear(supabase: any, year: number): Promise<RenewalResult> {
  const result: RenewalResult = { year, parents: 0, generated: 0, skippedExisting: 0, errors: 0 };

  const { data: parents, error } = await supabase
    .from('transactions')
    .select('id, user_id, description, amount, date, type, category_id, account_id, is_provision')
    .eq('is_fixed', true)
    .is('parent_transaction_id', null)
    .neq('type', 'transfer');

  if (error) throw error;
  if (!parents?.length) return result;
  result.parents = parents.length;

  for (let i = 0; i < parents.length; i += CHUNK) {
    const chunk = parents.slice(i, i + CHUNK) as FixedParent[];

    // Meses do ano-alvo que já têm filho, por pai
    const { data: existing, error: exErr } = await supabase
      .from('transactions')
      .select('parent_transaction_id, date')
      .in('parent_transaction_id', chunk.map((p) => p.id))
      .gte('date', `${year}-01-01`)
      .lte('date', `${year}-12-31`);

    if (exErr) {
      console.error('[fixed-renewal] erro ao ler filhos existentes:', exErr);
      result.errors += chunk.length;
      continue;
    }

    const have = new Set<string>(
      (existing ?? []).map((t: any) => `${t.parent_transaction_id}|${String(t.date).slice(0, 7)}`),
    );

    for (const parent of chunk) {
      const dayOfMonth = Number(parent.date.slice(8, 10));
      const rows: Record<string, unknown>[] = [];

      for (let m = 1; m <= 12; m++) {
        const ym = `${year}-${String(m).padStart(2, '0')}`;
        if (have.has(`${parent.id}|${ym}`)) {
          result.skippedExisting++;
          continue;
        }
        rows.push({
          user_id: parent.user_id,
          description: parent.description,
          amount: parent.amount,
          date: monthlyDate(year, m, dayOfMonth),
          type: parent.type,
          category_id: parent.category_id,
          account_id: parent.account_id,
          status: 'pending',
          // mesmo padrão de atomic_create_fixed_transaction
          is_fixed: true,
          is_provision: !!parent.is_provision,
          parent_transaction_id: parent.id,
        });
      }

      if (!rows.length) continue;

      // Sem retry automático no insert: um retry após timeout poderia duplicar.
      // A próxima execução completa o que faltar (idempotente).
      const { error: insErr } = await supabase.from('transactions').insert(rows);
      if (insErr) {
        console.error(`[fixed-renewal] falha ao gerar ${parent.id}:`, insErr.message);
        result.errors++;
        continue;
      }
      result.generated += rows.length;
    }
  }

  return result;
}

/** Ano seguinte no fuso do Brasil (a virada do ano é o que importa aqui). */
export function nextYearInBrazil(now = new Date()): number {
  const y = Number(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric' }).format(now),
  );
  return y + 1;
}
