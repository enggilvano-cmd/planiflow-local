/**
 * Parcelamento criado offline: uma transação atômica por parcela (com chave de
 * idempotência própria) e, no fim, os metadados que ligam as parcelas.
 */
import { supabase } from '@/integrations/supabase/client';
import { offlineQueue } from '../../offlineQueue';
import { logger } from '../../logger';
import { isMissingRpc } from '../../clientId';
import { ensureClientIdList, timed, type SyncHandler, type SyncPayload } from '../syncShared';

type InstallmentRecord = { transaction_id?: string; success?: boolean; error_message?: string };

/** Cria uma parcela; cai para a RPC antiga se o servidor ainda não tem a versão _idem. */
async function createInstallment(userId: string, transaction: SyncPayload, clientId: string, index: number): Promise<InstallmentRecord | null> {
  const args = {
    p_user_id: userId,
    p_description: transaction.description as string,
    p_amount: transaction.amount as number,
    p_date: transaction.date as string,
    p_type: transaction.type as 'income' | 'expense',
    // o banco aceita NULL; o gerador de tipos do Supabase não expressa isso
    p_category_id: (transaction.category_id ?? null) as string,
    p_account_id: transaction.account_id as string,
    p_status: transaction.status as 'pending' | 'completed',
    p_invoice_month: transaction.invoice_month ?? undefined,
    p_invoice_month_overridden: (transaction as { invoice_month_overridden?: boolean }).invoice_month_overridden ?? false,
  };
  const timeoutMsg = `Add installment ${index} RPC timed out after 30s`;
  let { data, error } = await timed(supabase.rpc('atomic_create_transaction_idem', { ...args, p_client_id: clientId }), timeoutMsg);
  if (isMissingRpc(error)) {
    // Servidor ainda sem a migração 20261222000000: comportamento anterior
    logger.warn('atomic_create_transaction_idem indisponível no servidor; usando versão não idempotente');
    ({ data, error } = await timed(supabase.rpc('atomic_create_transaction', args), timeoutMsg));
  }
  if (error) {throw error;}
  return data && Array.isArray(data) ? data[0] as InstallmentRecord : null;
}

/** Liga as parcelas: total, número de cada uma e a 1ª como pai. Só metadados. */
async function linkInstallments(createdIds: string[], total: number): Promise<void> {
  const parentId = createdIds[0];
  const results = await Promise.all(createdIds.map((id, index) =>
    timed(
      // eslint-disable-next-line no-restricted-syntax -- só metadados de parcelas após criação atômica; não altera valor/status
      supabase
        .from('transactions')
        .update({ installments: total, current_installment: index + 1, parent_transaction_id: parentId })
        .eq('id', id),
      `Update installment metadata ${index} timed out after 30s`
    )
  ));
  const failed = results.filter((r) => r.error);
  if (failed.length > 0) {
    logger.error('Error updating installment metadata in sync:', failed[0].error);
    throw failed[0].error;
  }
}

export const syncAddInstallments: SyncHandler = async ({ operation, payload, userId }) => {
  const { transactions, total_installments } = payload;
  if (!transactions || !Array.isArray(transactions)) {
    throw new Error('Invalid payload for add_installments');
  }

  // Retoma de onde a tentativa anterior parou
  const createdIds: string[] = payload.created_ids || [];
  // Uma chave por parcela: se a resposta da parcela i se perder, o retry não a duplica
  const keys = await ensureClientIdList(operation, payload, transactions.length);

  for (let i = createdIds.length; i < transactions.length; i++) {
    const transaction = transactions[i];
    if (!transaction || typeof transaction !== 'object') {
      logger.error('Invalid transaction in import operation');
      continue;
    }
    const record = await createInstallment(userId, transaction, keys[i], i);
    if (!record || record.success === false) {
      throw new Error(record?.error_message || 'Erro ao criar lançamento parcelado na sincronização');
    }
    if (record.transaction_id) {
      createdIds.push(record.transaction_id);
      // Progresso salvo a cada parcela: se cair, a próxima tentativa pula esta
      await offlineQueue.updateData(operation.id, { ...payload, created_ids: createdIds });
    }
  }

  if (createdIds.length !== total_installments) {
    logger.error('Mismatch between offline installments created and expected', {
      expected: total_installments,
      created: createdIds.length,
    });
    throw new Error('Erro ao registrar metadados das parcelas no sync');
  }

  await linkInstallments(createdIds, total_installments);
};
