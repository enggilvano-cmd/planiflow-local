/**
 * Importação de transações fixas: gravação no banco.
 *
 * Extraído de ImportFixedTransactionsModal (auditoria, item 23). Cada série é
 * criada pela Edge Function atomic-create-fixed, que chama
 * atomic_create_fixed_transaction: ela já gera, de forma atômica, o resto do ano
 * mais os 12 meses do ano seguinte. (O antigo bloco "meses extras" do cliente
 * recalculava o mesmo total, nunca gerava nada e, se gerasse, pularia fevereiro
 * para dias 29–31 e gravaria is_fixed = false: removido.)
 */
import { supabase } from '@/integrations/supabase/client';
import { toLocalDateString } from '@/lib/dateUtils';
import { logger } from '@/lib/logger';
import {
  firstOccurrenceDate,
  normalizeString,
  type ExistingFixedTransaction,
  type ImportedFixedTransaction,
} from './fixedImport';

const REQUEST_DELAY_MS = 100;   // entre chamadas, para não esbarrar no rate limit
const NEW_CATEGORY_COLOR = '#6b7280';

export interface FixedImportResult {
  successCount: number;
  errorCount: number;
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Mapa nome normalizado → id, criando de uma vez as categorias que faltam. */
async function ensureCategories(userId: string, names: string[]): Promise<Map<string, string>> {
  const { data: existing } = await supabase.from('categories').select('id, name').eq('user_id', userId);
  const map = new Map((existing ?? []).map((c) => [normalizeString(c.name), c.id]));

  const missing = [...new Set(names.map((n) => n.trim()))].filter((n) => !map.has(normalizeString(n)));
  if (missing.length > 0) {
    const { data: created, error } = await supabase
      .from('categories')
      .insert(missing.map((name) => ({ user_id: userId, name, type: 'both' as const, color: NEW_CATEGORY_COLOR })))
      .select();
    if (error) {
      logger.error('Error creating categories:', error);
      throw error;
    }
    created?.forEach((c) => map.set(normalizeString(c.name), c.id));
  }
  return map;
}

/**
 * Apaga as séries marcadas para substituição. A principal pode estar concluída
 * (afeta saldo), então recalcula o saldo das contas atingidas.
 */
async function deleteReplaced(userId: string, ids: string[], existing: ExistingFixedTransaction[]): Promise<void> {
  if (ids.length === 0) {return;}
  const idSet = new Set(ids);
  const accountIds = [...new Set(existing.filter((tx) => idSet.has(tx.id)).map((tx) => tx.account_id).filter(Boolean))];

  // eslint-disable-next-line no-restricted-syntax -- substituição na importação de fixas; saldo recalculado logo abaixo
  const { error } = await supabase.from('transactions').delete().in('id', ids).eq('user_id', userId);
  if (error) {throw error;}

  for (const accountId of accountIds) {
    const { error: recalcError } = await supabase.rpc('recalculate_account_balance', { p_account_id: accountId });
    if (recalcError) {logger.error('Error recalculating account balance after replace:', recalcError);}
  }
}

async function createSeries(t: ImportedFixedTransaction, categoryId: string | null): Promise<boolean> {
  const { data, error } = await supabase.functions.invoke('atomic-create-fixed', {
    body: {
      description: t.descricao.trim(),
      amount: Math.round(Math.abs(t.valor) * 100) / 100,
      date: toLocalDateString(firstOccurrenceDate(t.diaDoMes)),
      type: t.parsedType,
      category_id: categoryId,
      account_id: t.accountId,
      status: 'pending',
      is_provision: Boolean(t.isProvision),
    },
  });
  if (error) {
    logger.error('Error creating fixed transaction:', error);
    return false;
  }
  return Boolean(data?.success);
}

/**
 * Cria as categorias que faltam, apaga as séries substituídas e cria as novas,
 * uma por vez. Erros de uma série não interrompem as demais.
 */
export async function importFixedTransactions(params: {
  toCreate: ImportedFixedTransaction[];
  toReplaceIds: string[];
  existing: ExistingFixedTransaction[];
}): Promise<FixedImportResult> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {throw new Error('Usuário não autenticado');}

  const categoryMap = await ensureCategories(user.id, params.toCreate.map((t) => t.categoria));
  await deleteReplaced(user.id, params.toReplaceIds, params.existing);

  const result: FixedImportResult = { successCount: 0, errorCount: 0 };
  for (const t of params.toCreate) {
    try {
      const ok = await createSeries(t, categoryMap.get(normalizeString(t.categoria)) || null);
      if (ok) {result.successCount++;} else {result.errorCount++;}
    } catch (error) {
      logger.error('Error importing transaction:', error);
      result.errorCount++;
    }
    await delay(REQUEST_DELAY_MS);
  }
  return result;
}

/** Principais das séries fixas do usuário (para detectar duplicatas). */
export async function loadExistingFixed(): Promise<ExistingFixedTransaction[]> {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {return [];}
    const { data, error } = await supabase
      .from('transactions')
      .select('id, description, account_id, amount, date, type, category_id, is_provision')
      .eq('user_id', user.id)
      .eq('is_fixed', true)
      .is('parent_transaction_id', null);
    if (error) {throw error;}
    return (data ?? []) as ExistingFixedTransaction[];
  } catch (error) {
    logger.error('Error loading existing fixed transactions:', error);
    return [];
  }
}
