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
}

export interface GenerationSummary {
  parents: number;
  generated: number;
  skipped: number;
  failed: { description: string; error: string }[];
}

const MONTHS = 12;

/** Gera 12 meses a partir do mês seguinte ao último já gerado. Retorna quantos criou. */
export async function generateNext12Months(parent: FixedParent, userId: string): Promise<number> {
  const { data: last, error: lastError } = await supabase
    .from('transactions')
    .select('date')
    .eq('parent_transaction_id', parent.id)
    .order('date', { ascending: false })
    .limit(1);

  if (lastError) {throw lastError;}

  const parentDate = parseLocalDate(toLocalDateString(parent.date));
  const base = last && last.length > 0 ? parseLocalDate(last[0].date) : parentDate;
  const dayOfMonth = parentDate.getDate();

  const rows: TablesInsert<'transactions'>[] = [];
  for (let i = 1; i <= MONTHS; i++) {
    const year = base.getFullYear();
    const month = base.getMonth() + i;
    // dia do fixo, limitado ao último dia do mês (ex.: 31 -> 28/29 em fevereiro)
    const lastDay = new Date(year, month + 1, 0).getDate();
    const date = new Date(year, month, Math.min(dayOfMonth, lastDay));

    rows.push({
      description: parent.description,
      amount: parent.amount,
      date: toLocalDateString(date),
      type: parent.type as TablesInsert<'transactions'>['type'],
      category_id: parent.category_id,
      account_id: parent.account_id,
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
