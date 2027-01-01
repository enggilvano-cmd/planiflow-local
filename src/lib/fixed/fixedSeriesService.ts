/**
 * Planejamento (transações fixas): gravações com caminho online e offline.
 * Extraído de FixedTransactionsPage (auditoria, item 23). Cada função devolve
 * o resultado; a tela decide os avisos.
 *
 * Online: funções atômicas do banco (criar/editar série) e a Edge Function de
 * exclusão. Offline (ou sem conexão no meio do caminho): cópia local +
 * operação na fila, sincronizada depois.
 */
import { supabase } from '@/integrations/supabase/client';
import type { Json } from '@/integrations/supabase/types';
import type { TransactionRecord } from '@/types';
import { offlineQueue } from '@/lib/offlineQueue';
import { offlineDatabase } from '@/lib/offlineDatabase';
import { logger } from '@/lib/logger';
import { dayToAdjust } from '@/lib/fixed/dayToAdjust';
import { isMissingRpc, newClientId } from '@/lib/clientId';
import { isNetworkError } from '@/lib/networkErrors';
import { generateNext12Months } from '@/lib/fixedGeneration';
import { edgeFunctionErrorMessage } from '@/lib/edgeFunctionErrors';

const TEMP_PREFIX = 'temp-';
export const isTempId = (id: string): boolean => id.startsWith(TEMP_PREFIX);

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : (error as { message?: string })?.message ?? String(error);

/**
 * A requisição não chegou ao servidor (sem rede, timeout, Edge Function
 * inalcançável). Erro DEVOLVIDO pelo servidor não conta: ir para a fila só
 * adiaria a mesma falha. (Antes eram três listas diferentes, e a exclusão
 * tratava FunctionsHttpError, resposta de erro do servidor, como sem rede.)
 */
export const isOfflineFailure = (error: unknown): boolean => {
  const msg = messageOf(error);
  return isNetworkError(msg) || msg.includes('Failed to send a request');
};

async function cacheFromServer(query: PromiseLike<{ data: unknown[] | null }>): Promise<void> {
  const { data } = await query;
  if (data && data.length > 0) {
    await offlineDatabase.saveTransactions(data as TransactionRecord[]);
  }
}

// ---------------------------------------------------------------------------
// Criar
// ---------------------------------------------------------------------------

export interface NewFixedInput {
  description: string;
  amount: number;
  type: 'income' | 'expense';
  category_id: string | null;
  account_id: string;
  date: string;
  status?: 'pending' | 'completed';
  is_provision?: boolean;
  /** Dia do vencimento, quando não cabe no mês de `date` (31 em fevereiro) */
  day_of_month?: number;
}

export type CreateOutcome =
  | { mode: 'online'; createdCount: number; dayNotAdjusted?: boolean }
  | { mode: 'offline' };

async function createOffline(userId: string, input: NewFixedInput, clientId: string): Promise<CreateOutcome> {
  const tempId = `${TEMP_PREFIX}${Date.now()}`;
  const status = input.status || 'pending';
  const now = new Date().toISOString();
  const { day_of_month: _day, ...row } = input;

  // Nome da categoria/conta para a tela enquanto não sincroniza
  const cat = input.category_id
    ? (await offlineDatabase.getCategories(userId)).find((c) => c.id === input.category_id)
    : undefined;
  const acc = input.account_id
    ? (await offlineDatabase.getAccounts(userId)).find((a) => a.id === input.account_id)
    : undefined;

  await offlineDatabase.saveTransactions([{
    ...row,
    id: tempId,
    user_id: userId,
    is_fixed: true,
    status,
    created_at: now,
    updated_at: now,
    parent_transaction_id: null,
    category: cat ? { name: cat.name, color: cat.color } : null,
    account: acc ? { name: acc.name } : null,
  } as unknown as TransactionRecord]);

  await offlineQueue.enqueue({
    type: 'add_fixed_transaction',
    data: {
      // ID da cópia local: a sincronização a remove quando a série real chegar
      id: tempId,
      client_id: clientId,
      description: input.description,
      amount: input.amount,
      // a Edge Function atomic-create-fixed exige `date`
      date: input.date,
      ...(dayToAdjust(input) && { day_of_month: input.day_of_month }),
      recurrence: 'monthly',
      type: input.type,
      category_id: input.category_id || null,
      account_id: input.account_id,
      status,
      is_provision: input.is_provision || false,
    },
  });
  return { mode: 'offline' };
}

/** Mensagem amigável para erros conhecidos da criação. */
export function createErrorMessage(error: unknown): string {
  const msg = messageOf(error);
  if (msg.includes('Account not found')) {return 'A conta selecionada não existe ou não pertence a você.';}
  if (msg.includes('Category not found')) {return 'A categoria selecionada não existe ou não pertence a você.';}
  return error instanceof Error ? error.message : 'Não foi possível adicionar o lançamento fixo.';
}

/**
 * Cria a série (principal + ocorrências geradas pelo banco). A mesma chave de
 * idempotência vale para a tentativa online e para o fallback offline.
 */
export async function createFixedSeries(userId: string, input: NewFixedInput, isOnline: boolean): Promise<CreateOutcome> {
  const clientId = newClientId();
  if (!isOnline) {return createOffline(userId, input, clientId);}

  try {
    const args = {
      p_user_id: userId,
      p_description: input.description,
      p_amount: input.amount,
      p_date: input.date,
      p_type: input.type,
      // '' não é UUID válido; o banco aceita NULL (o gerador de tipos não expressa isso)
      p_category_id: (input.category_id || null) as string,
      p_account_id: input.account_id,
      p_status: input.status || 'pending',
      p_is_provision: input.is_provision || false,
    };
    let { data, error } = await supabase.rpc('atomic_create_fixed_transaction_idem', { ...args, p_client_id: clientId });
    if (isMissingRpc(error)) {
      logger.warn('atomic_create_fixed_transaction_idem indisponível no servidor; usando versão não idempotente');
      ({ data, error } = await supabase.rpc('atomic_create_fixed_transaction', args));
    }
    if (error) {throw error;}

    const result = Array.isArray(data) ? data[0] : data;
    if (!result?.success) {
      throw new Error(result?.error_message || 'Erro ao criar lançamento fixo');
    }

    const day = dayToAdjust(input);
    if (day && result.parent_id) {
      // A série já existe: falhar aqui não pode parecer que nada foi criado
      try {
        await editFixedSeries(userId, result.parent_id, { day_of_month: day }, true);
      } catch (error) {
        logger.error('Série criada, mas o dia do vencimento não foi ajustado:', error);
        return { mode: 'online', createdCount: result.created_count || 1, dayNotAdjusted: true };
      }
    }

    // Cache offline atualizado com as fixas do servidor
    await cacheFromServer(supabase.from('transactions').select('*').eq('user_id', userId).eq('is_fixed', true));
    return { mode: 'online', createdCount: result.created_count || 1 };
  } catch (error) {
    if (isOfflineFailure(error)) {
      logger.warn('Sem conexão ao criar transação fixa; salvando offline.');
      return createOffline(userId, input, clientId);
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Editar
// ---------------------------------------------------------------------------

export type EditOutcome = { mode: 'online' } | { mode: 'offline' };

async function editOffline(parentId: string, seriesUpdates: Record<string, unknown>): Promise<EditOutcome> {
  if (isTempId(parentId)) {
    // Criada offline e ainda não sincronizada: aplica a edição na própria
    // criação pendente (não há série no servidor para editar)
    const pending = (await offlineQueue.getAll()).find(
      (op) => op.type === 'add_fixed_transaction' && op.data?.id === parentId && op.status !== 'failed'
    );
    if (pending) {
      // day_of_month vai junto: a sincronização o aplica depois de criar
      await offlineQueue.updateData(pending.id, { ...pending.data, ...seriesUpdates });
      return { mode: 'offline' };
    }
  }
  // A série inteira, não só a principal
  await offlineQueue.enqueue({ type: 'edit_fixed_series', data: { parent_id: parentId, updates: seriesUpdates } });
  return { mode: 'offline' };
}

/**
 * Edita a série numa chamada atômica (principal se pendente + ocorrências
 * pendentes; concluídas preservadas). Falha do servidor relança: nada foi
 * gravado e quem chama desfaz a alteração otimista.
 */
export async function editFixedSeries(
  userId: string,
  parentId: string,
  seriesUpdates: Record<string, unknown>,
  isOnline: boolean,
): Promise<EditOutcome> {
  if (!isOnline || isTempId(parentId)) {return editOffline(parentId, seriesUpdates);}
  try {
    const { data, error } = await supabase.rpc('atomic_edit_fixed_series', {
      p_user_id: userId,
      p_parent_id: parentId,
      p_updates: seriesUpdates as Json,
    });
    if (error) {throw error;}
    const result = Array.isArray(data) ? data[0] : data;
    if (!result?.success) {
      throw new Error(result?.error_message || 'Erro ao editar o lançamento fixo');
    }
    await cacheFromServer(
      supabase.from('transactions').select('*').eq('user_id', userId).or(`id.eq.${parentId},parent_transaction_id.eq.${parentId}`)
    );
    return { mode: 'online' };
  } catch (error) {
    if (isOfflineFailure(error)) {
      logger.warn('Sem conexão ao editar a série; enfileirando.');
      return editOffline(parentId, seriesUpdates);
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Excluir
// ---------------------------------------------------------------------------

export type DeleteOutcome =
  | { mode: 'online'; keptCompleted: boolean }
  | { mode: 'offline' };

async function deleteOffline(userId: string, id: string): Promise<DeleteOutcome> {
  await offlineDatabase.deleteFixedSeries(id, userId);
  // Criação ainda na fila: o sync de 'delete' reconhece o temporário e conclui sem chamar o servidor
  await offlineQueue.enqueue({ type: 'delete', data: { id, scope: 'all' as const } });
  return { mode: 'offline' };
}

/**
 * Exclui a série: remove a principal e as ocorrências PENDENTES; as concluídas
 * ficam (já afetaram o saldo).
 */
export async function deleteFixedSeries(userId: string, id: string, isOnline: boolean): Promise<DeleteOutcome> {
  if (!isOnline || isTempId(id)) {return deleteOffline(userId, id);}
  try {
    const { data, error } = await supabase.functions.invoke('atomic-delete-transaction', {
      body: { transaction_id: id, scope: 'all' },
    });
    if (error) {
      if (isOfflineFailure(error)) {throw error;}
      throw new Error(await edgeFunctionErrorMessage(error, 'Exclusão recusada'));
    }
    // Antes só `error` era conferido: uma recusa com success=false passava como removida
    if ((data as { success?: boolean } | null)?.success === false) {
      throw new Error((data as { error?: string; message?: string }).error || (data as { message?: string }).message || 'Exclusão recusada');
    }

    const { count } = await supabase
      .from('transactions')
      .select('*', { count: 'exact', head: true })
      .eq('parent_transaction_id', id)
      .eq('status', 'completed');

    await offlineDatabase.deleteFixedSeries(id, userId);
    return { mode: 'online', keptCompleted: count !== null && count > 0 };
  } catch (error) {
    if (isOfflineFailure(error)) {
      logger.warn('Sem conexão ao excluir a série; enfileirando.');
      return deleteOffline(userId, id);
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Gerar mais 12 meses (botão manual)
// ---------------------------------------------------------------------------

export type GenerateOutcome = { status: 'generated' } | { status: 'not_synced' };

export async function generateMoreMonths(userId: string, id: string): Promise<GenerateOutcome> {
  if (isTempId(id)) {return { status: 'not_synced' };}

  const { data: main, error } = await supabase.from('transactions').select('*').eq('id', id).maybeSingle();
  if (error || !main) {throw new Error('Lançamento não encontrado');}

  // Mesma geração do botão "Gerar 12 meses (todos)"
  await generateNext12Months(main, userId);

  await cacheFromServer(supabase.from('transactions').select('*').eq('id', id).eq('user_id', userId));
  return { status: 'generated' };
}

// ---------------------------------------------------------------------------
// Exportação
// ---------------------------------------------------------------------------

const PAGE_SIZE = 1000; // limite de linhas por consulta do PostgREST

/**
 * Ocorrências pendentes por série (antes era uma consulta por transação fixa).
 * Lê em páginas: o servidor devolve no máximo 1.000 linhas por consulta.
 */
export async function countPendingChildren(parentIds: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (parentIds.length === 0) {return counts;}
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from('transactions')
      .select('parent_transaction_id')
      .in('parent_transaction_id', parentIds)
      .eq('status', 'pending')
      .order('id')
      .range(from, from + PAGE_SIZE - 1);
    if (error) {throw error;}
    for (const row of data ?? []) {
      const pid = row.parent_transaction_id as string;
      counts.set(pid, (counts.get(pid) ?? 0) + 1);
    }
    if (!data || data.length < PAGE_SIZE) {return counts;}
  }
}
