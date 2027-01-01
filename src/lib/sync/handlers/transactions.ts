/**
 * Handlers de transações: todos passam pelas funções atômicas do servidor
 * (Edge Functions atomic-* ou RPCs atomic_*), que cuidam do saldo.
 */
import { supabase } from '@/integrations/supabase/client';
import { logger } from '../../logger';
import { dayToAdjust } from '@/lib/fixed/dayToAdjust';
import {
  PermanentSyncError,
  assertDbOk,
  assertInvokeOk,
  assertRecordOk,
  ensureClientId,
  isTempIdValue,
  recordTempId,
  removeLocalTempCopy,
  timed,
  type RecordResult,
  type SyncHandler,
} from '../syncShared';

export const syncTransaction: SyncHandler = async ({ operation, payload, ctx, originalTempId }) => {
  await ensureClientId(operation, payload);
  const body = { transaction: payload };
  logger.info('🔄 [SYNC] Payload:', JSON.stringify(body, null, 2));
  const response = await timed(
    supabase.functions.invoke('atomic-transaction', { body }),
    'Transaction function invocation timed out after 30s'
  );
  logger.info('🔄 [SYNC] Resposta:', JSON.stringify({ data: response.data, error: response.error }, null, 2));
  await assertInvokeOk(response, 'Criar lançamento');

  const responseData = response.data as { transaction?: { id: string } };
  await recordTempId(ctx, originalTempId, responseData?.transaction?.id);
};

export const syncEdit: SyncHandler = async ({ payload }) => {
  // Telas diferentes enfileiram `id` ou `transaction_id`; a função exige transaction_id
  const editBody = { ...payload, transaction_id: payload.transaction_id ?? payload.id };
  if (!editBody.transaction_id) {
    throw new Error('Editar lançamento: operação sem ID do lançamento');
  }
  await assertInvokeOk(
    await timed(
      supabase.functions.invoke('atomic-edit-transaction', { body: editBody }),
      'Edit transaction function invocation timed out after 30s'
    ),
    'Editar lançamento'
  );
};

/**
 * Série inteira numa única transação no servidor (principal pendente + filhas
 * pendentes); qualquer falha desfaz tudo e a operação fica na fila.
 */
export const syncEditFixedSeries: SyncHandler = async ({ payload, userId }) => {
  if (!payload.parent_id) {
    throw new PermanentSyncError('Editar série fixa: operação sem ID da série');
  }
  const response = await timed(
    supabase.rpc('atomic_edit_fixed_series', {
      p_user_id: userId,
      p_parent_id: payload.parent_id,
      p_updates: payload.updates ?? {},
    }),
    'Edit fixed series RPC timed out after 30s'
  );
  assertDbOk(response, 'Editar série fixa');
  assertRecordOk(response.data, 'Editar série fixa');
};

/**
 * Telas diferentes enfileiram p_transaction_id / transaction_id / id e
 * p_scope / scope. (Antes só p_transaction_id|id era lido: exclusões com
 * `transaction_id` iam com NULL e eram dadas como concluídas sem excluir nada.)
 */
export const syncDelete: SyncHandler = async ({ payload, userId }) => {
  const deleteId = payload.p_transaction_id || payload.transaction_id || payload.id;
  const deleteScope = payload.p_scope || payload.scope || 'current';
  if (!deleteId) {
    throw new Error('Excluir lançamento: operação sem ID do lançamento');
  }
  const response = await timed(
    supabase.rpc('atomic_delete_transaction', {
      p_user_id: userId,
      p_transaction_id: deleteId,
      p_scope: deleteScope,
    }),
    'Delete transaction RPC timed out after 30s'
  );
  assertDbOk(response, 'Excluir lançamento');
  const record = (Array.isArray(response.data) ? response.data[0] : response.data) as RecordResult | null;
  // Já excluída (outro dispositivo ou tentativa anterior que chegou ao servidor) = sucesso idempotente
  if (record?.success === false && record.message === 'Transaction not found') {
    logger.info('Transaction already deleted on server, treating delete as done');
    return;
  }
  assertRecordOk(record, 'Excluir lançamento');
};

export const syncTransfer: SyncHandler = async ({ operation, payload }) => {
  await ensureClientId(operation, payload);
  await assertInvokeOk(
    await timed(
      supabase.functions.invoke('atomic-transfer', { body: { transfer: payload } }),
      'Transfer function invocation timed out after 30s'
    ),
    'Transferência'
  );
};

export const syncCreditPayment: SyncHandler = async ({ operation, payload }) => {
  await ensureClientId(operation, payload);
  await assertInvokeOk(
    await timed(
      supabase.functions.invoke('atomic-pay-bill', { body: payload }),
      'Credit payment function invocation timed out after 30s'
    ),
    'Pagamento de fatura'
  );
};

export const syncAddFixedTransaction: SyncHandler = async ({ operation, payload, userId }) => {
  if (isTempIdValue(payload.id)) {delete payload.id;}
  // Operações antigas da tela de fixas foram enfileiradas com `start_date`,
  // mas a função exige `date` (falhavam sempre na validação)
  if (!payload.date && payload.start_date) {payload.date = payload.start_date;}
  await ensureClientId(operation, payload);
  const day = dayToAdjust(payload);
  delete payload.day_of_month;
  const created = await assertInvokeOk(
    await timed(
      supabase.functions.invoke('atomic-create-fixed', { body: payload }),
      'Add fixed transaction function invocation timed out after 30s'
    ),
    'Criar lançamento fixo'
  );
  // Dia 29-31 que não cabia no mês inicial. Se falhar, a operação é repetida:
  // a criação é idempotente (client_id) e devolve a mesma série.
  const parentId = (created as { parent_id?: string } | null)?.parent_id;
  if (day && parentId) {
    const response = await timed(
      supabase.rpc('atomic_edit_fixed_series', { p_user_id: userId, p_parent_id: parentId, p_updates: { day_of_month: day } }),
      'Edit fixed series RPC timed out after 30s'
    );
    assertDbOk(response, 'Ajustar dia do lançamento fixo');
    assertRecordOk(response.data, 'Ajustar dia do lançamento fixo');
  }
  // A série real chega no sync-down; a cópia temporária da tela de fixas sai
  if (isTempIdValue(operation.data?.id)) {
    await removeLocalTempCopy(operation.data.id as string);
  }
};
