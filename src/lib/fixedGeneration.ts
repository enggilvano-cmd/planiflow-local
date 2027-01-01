import { supabase } from '@/integrations/supabase/client';
import type { TablesInsert } from '@/integrations/supabase/types';
import { parseLocalDate, toLocalDateString } from '@/lib/dateUtils';
import { logger } from '@/lib/logger';

/**
 * Geração dos próximos 12 meses de lançamentos fixos (menu Planejamento).
 *
 * Usada pelo botão de cada lançamento e pelo botão "Gerar 12 meses (todos)".
 * Os filhos seguem o mesmo padrão da função do banco que cria o fixo
 * (atomic_create_fixed_transaction): is_fixed = true e is_provision herdado do
 * pai. Antes, o botão gravava is_fixed = false e omitia is_provision — os meses
 * gerados de uma provisão viravam lançamentos comuns.
 */

export interface FixedParent {
  id: string;
  description: string;
  amount: number;
  date: string | Date;
  type: string;
  category_id: string | null;
  account_id: string;
  is_provision?: boolean | null;
  status?: string | null;
}

export interface GenerationSummary {
  parents: number;
  generated: number;
  skipped: number;
  failed: { description: string; error: string }[];
}

const MONTHS = 12;

/** Mês já gerado da série (mais recente primeiro). */
export interface RecentOccurrence {
  date: string;
  description?: string;
  amount?: number;
  category_id?: string | null;
  account_id?: string;
}

export interface SeriesTemplate {
  description: string;
  amount: number;
  category_id: string | null;
  account_id: string;
  dayOfMonth: number;
}

/**
 * De onde copiar os próximos meses. Antes era sempre o lançamento principal,
 * que editar "todas" (com o 1º mês pago) ou editar pelos Lançamentos não
 * atualiza: gerar trazia de volta o valor, o nome e o dia antigos.
 *
 * - Valores: os mais frequentes entre os 3 meses mais recentes (empate: o mais
 *   recente). Uma edição de "todas"/"esta e as próximas" vale; uma exceção só
 *   no último mês ("apenas esta") não se espalha para os 12 seguintes.
 * - Dia: o mais comum entre os mesmos 3 meses. Um dia que é o último do mês
 *   (28/02, 30/04) também conta para dias maiores (série do dia 31). Assim um
 *   mês com a data ajustada sozinho (ex.: 12 numa série do dia 10) não muda a
 *   série, e uma mudança de dia em "todas" vale.
 * - Série ainda sem meses gerados: o próprio principal.
 */
export function seriesTemplate(parent: FixedParent, recent: RecentOccurrence[]): SeriesTemplate {
  const parentDay = parseLocalDate(toLocalDateString(parent.date)).getDate();
  const fromParent = { description: parent.description, amount: parent.amount, category_id: parent.category_id, account_id: parent.account_id };

  const candidates = recent.slice(0, 3).filter((r) => r.amount !== undefined && r.description !== undefined && r.account_id !== undefined);
  let values = fromParent;
  if (candidates.length > 0) {
    const counts = new Map<string, { n: number; first: number; v: typeof fromParent }>();
    candidates.forEach((r, i) => {
      const v = { description: r.description as string, amount: Number(r.amount), category_id: r.category_id ?? null, account_id: r.account_id as string };
      const key = JSON.stringify([v.description, v.amount, v.category_id, v.account_id]);
      const cur = counts.get(key);
      if (cur) {cur.n++;} else {counts.set(key, { n: 1, first: i, v });}
    });
    values = [...counts.values()].sort((a, b) => b.n - a.n || a.first - b.first)[0].v;
  }

  const dayOfMonth = recent.length > 0 ? seriesDay(recent.slice(0, 3)) : parentDay;

  return { ...values, dayOfMonth };
}

/** Dia mais comum entre os meses dados (mais recente primeiro), contando o fim de mês. */
function seriesDay(recent: RecentOccurrence[]): number {
  const occ = recent.map((r) => {
    const d = parseLocalDate(r.date);
    const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    return { day: d.getDate(), isMonthEnd: d.getDate() === lastDay };
  });
  const candidates = [...new Set(occ.map((o) => o.day))];
  const score = (c: number) => occ.filter((o) => o.day === c || (o.isMonthEnd && c >= o.day)).length;
  // maior pontuação; empate: o dia do mês mais recente entre os empatados
  return candidates.sort((a, b) => score(b) - score(a) || occ.findIndex((o) => o.day === a) - occ.findIndex((o) => o.day === b))[0];
}

/** Gera 12 meses depois do último já gerado (ou a partir do mês atual, se não houver). Retorna quantos criou. */
export async function generateNext12Months(parent: FixedParent, userId: string): Promise<number> {
  const { data: recent, error: lastError } = await supabase
    .from('transactions')
    .select('date, description, amount, category_id, account_id')
    .eq('parent_transaction_id', parent.id)
    .order('date', { ascending: false })
    .limit(MONTHS);

  if (lastError) {throw lastError;}

  const occurrences = (recent ?? []) as RecentOccurrence[];
  const parentDate = parseLocalDate(toLocalDateString(parent.date));
  // Continua do último mês gerado. Sem nenhum (ex.: todas as ocorrências
  // excluídas em Lançamentos), começa no mês da série ou no atual, o que vier
  // depois — antes pulava o primeiro mês ou recriava meses já passados.
  let base: Date;
  if (occurrences.length > 0) {
    base = parseLocalDate(occurrences[0].date);
  } else {
    const now = new Date();
    const first = new Date(Math.max(
      new Date(parentDate.getFullYear(), parentDate.getMonth() + (parent.status === 'completed' ? 1 : 0), 1).getTime(),
      new Date(now.getFullYear(), now.getMonth(), 1).getTime(),
    ));
    base = new Date(first.getFullYear(), first.getMonth() - 1, 1);
  }
  const template = seriesTemplate(parent, occurrences);
  const dayOfMonth = template.dayOfMonth;

  const rows: TablesInsert<'transactions'>[] = [];
  for (let i = 1; i <= MONTHS; i++) {
    const year = base.getFullYear();
    const month = base.getMonth() + i;
    // dia do fixo, limitado ao último dia do mês (ex.: 31 -> 28/29 em fevereiro)
    const lastDay = new Date(year, month + 1, 0).getDate();
    const date = new Date(year, month, Math.min(dayOfMonth, lastDay));

    rows.push({
      description: template.description,
      amount: template.amount,
      date: toLocalDateString(date),
      type: parent.type as TablesInsert<'transactions'>['type'],
      category_id: template.category_id,
      account_id: template.account_id,
      status: 'pending',
      user_id: userId,
      is_fixed: true,
      is_provision: !!parent.is_provision,
      parent_transaction_id: parent.id,
    });
  }

  // eslint-disable-next-line no-restricted-syntax -- ocorrências futuras de série fixa: status pending, não afetam saldo
  const { error } = await supabase.from('transactions').insert(rows);
  if (error) {throw error;}
  return rows.length;
}

/**
 * Gera os próximos 12 meses de todos os fixos, um por vez (cada um continua do
 * seu último mês gerado). Falhas não interrompem os demais.
 */
export async function generateNext12MonthsForAll(
  parents: FixedParent[],
  userId: string,
  onProgress?: (done: number, total: number) => void,
): Promise<GenerationSummary> {
  const summary: GenerationSummary = { parents: parents.length, generated: 0, skipped: 0, failed: [] };

  for (let i = 0; i < parents.length; i++) {
    const parent = parents[i];
    if (parent.id.startsWith('temp-')) {
      summary.skipped++; // ainda não sincronizado com o servidor
    } else {
      try {
        summary.generated += await generateNext12Months(parent, userId);
      } catch (error) {
        const message = error instanceof Error ? error.message : String((error as { message?: string })?.message ?? error);
        logger.error(`[fixedGeneration] falha em "${parent.description}":`, error);
        summary.failed.push({ description: parent.description, error: message });
      }
    }
    onProgress?.(i + 1, parents.length);
  }

  return summary;
}
