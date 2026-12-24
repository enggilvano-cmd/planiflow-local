/**
 * Handlers de contas, categorias, logout e "limpar todos os dados".
 */
import { supabase } from '@/integrations/supabase/client';
import type { TablesInsert } from '@/integrations/supabase/types';
import { logger } from '@/lib/logger';
import { assertDbOk, recordTempId, timed, type SyncHandler } from '../syncShared';

/**
 * Operações enfileiradas por versões antigas do app gravavam o limite em
 * limit_amount (CENTAVOS), coluna que não existe mais. Converte para
 * credit_limit (REAIS); sem isso a operação falharia para sempre na fila.
 */
export function withoutLegacyLimit<T extends Record<string, unknown>>(data: T): T {
  if (!data || !('limit_amount' in data)) {return data;}
  const { limit_amount, ...rest } = data as T & { limit_amount?: number | null };
  if (rest.credit_limit === undefined) {
    (rest as Record<string, unknown>).credit_limit =
      limit_amount === null || limit_amount === undefined ? null : Math.round(Number(limit_amount)) / 100;
  }
  return rest as unknown as T;
}

export const syncAddAccount: SyncHandler = async ({ payload, userId, ctx, originalTempId }) => {
  const { data, error } = await timed(
    supabase.from('accounts').insert({ ...withoutLegacyLimit(payload), user_id: userId } as TablesInsert<'accounts'>).select().single(),
    'Add account query timed out after 30s'
  );
  if (error) {throw error;}
  await recordTempId(ctx, originalTempId, data?.id);
};

export const syncEditAccount: SyncHandler = async ({ payload }) => {
  assertDbOk(
    await timed(
      supabase.from('accounts').update(withoutLegacyLimit(payload.updates)).eq('id', payload.account_id),
      'Edit account query timed out after 30s'
    ),
    'Editar conta'
  );
};

export const syncDeleteAccount: SyncHandler = async ({ payload }) => {
  assertDbOk(
    await timed(
      supabase.from('accounts').delete().eq('id', payload.account_id),
      'Delete account query timed out after 30s'
    ),
    'Excluir conta'
  );
};

export const syncAddCategory: SyncHandler = async ({ payload, userId, ctx, originalTempId }) => {
  const { data, error } = await timed(
    supabase.from('categories').insert({ ...payload, user_id: userId } as TablesInsert<'categories'>).select().single(),
    'Add category query timed out after 30s'
  );
  if (error) {throw error;}
  await recordTempId(ctx, originalTempId, data?.id);
};

export const syncEditCategory: SyncHandler = async ({ payload }) => {
  assertDbOk(
    await timed(
      supabase.from('categories').update(payload.updates).eq('id', payload.category_id),
      'Edit category query timed out after 30s'
    ),
    'Editar categoria'
  );
};

export const syncDeleteCategory: SyncHandler = async ({ payload }) => {
  assertDbOk(
    await timed(
      supabase.from('categories').delete().eq('id', payload.category_id),
      'Delete category query timed out after 30s'
    ),
    'Excluir categoria'
  );
};

/**
 * 'logout' enfileirado por versões antigas no logout offline. O logout local já
 * aconteceu; reprocessá-lo deslogava a sessão ATUAL e apagava a fila (inclusive
 * operações feitas depois). Agora só sai da fila.
 */
export const syncLogout: SyncHandler = async () => {
  logger.info('Operação logout antiga descartada (o logout local já foi feito)');
};

/**
 * Apaga tudo do usuário no servidor: transações, depois contas, depois categorias.
 * Cada etapa é conferida: antes, um erro do banco era ignorado e a operação
 * saía da fila como concluída, com os dados ainda no servidor. Repetir é seguro.
 */
export const syncClearAllData: SyncHandler = async ({ userId }) => {
  assertDbOk(
    await timed(
      // eslint-disable-next-line no-restricted-syntax -- limpar todos os dados: contas também são apagadas, não sobra saldo a manter
      supabase.from('transactions').delete().eq('user_id', userId),
      'Clear transactions timed out after 30s'
    ),
    'Limpar lançamentos'
  );
  assertDbOk(
    await timed(supabase.from('accounts').delete().eq('user_id', userId), 'Clear accounts timed out after 30s'),
    'Limpar contas'
  );
  assertDbOk(
    await timed(supabase.from('categories').delete().eq('user_id', userId), 'Clear categories timed out after 30s'),
    'Limpar categorias'
  );
};
