import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { queryKeys } from '@/lib/queryClient';
import { QueryInvalidationHelper } from '@/lib/queryInvalidationHelper';

// Um helper por QueryClient (compartilhado entre componentes). Antes era criado
// a cada render: as funções invalidate* mudavam a cada render, o canal do tempo
// real (que depende delas) era derrubado e reaberto a cada render, e a proteção
// contra invalidações simultâneas nunca funcionava (cada instância tinha a sua).
const helpers = new WeakMap<object, QueryInvalidationHelper>();
function getHelper(queryClient: ReturnType<typeof useQueryClient>): QueryInvalidationHelper {
  let helper = helpers.get(queryClient);
  if (!helper) {
    helper = new QueryInvalidationHelper(queryClient);
    helpers.set(queryClient, helper);
  }
  return helper;
}

/**
 * ✅ P2-1 FIX: Custom hook para invalidação consistente de queries
 * 
 * Centraliza padrões duplicados de invalidação:
 * - transactionsBase + accounts (transações e saldos)
 * - categories (categorias)
 * - Etc.
 * 
 * Uso:
 * const { invalidateTransactions, invalidateCategories } = useQueryInvalidation();
 * await invalidateTransactions();
 */

export function useQueryInvalidation() {
  const queryClient = useQueryClient();
  const helper = getHelper(queryClient);

  /**
   * Invalida transações e contas (padrão mais comum)
   * Usado após criar/editar/deletar transações
   * 
   * ✅ Garante refetch de todas as variações de transações:
   * - Transações paginadas (AddTransactionModal, EditTransactionModal, etc)
   * - Transações sem paginação (Dashboard, Analytics)
   * - Recalcular provisioned transactions nos cards
   */
  const invalidateTransactions = useCallback(
    async (options = {}) => {
      await helper.invalidateMultiple([
        queryKeys.transactionsBase,
        queryKeys.accounts,
      ], {
        // Recarrega só as consultas EM TELA; as demais ficam marcadas como
        // desatualizadas e recarregam quando voltarem a ser exibidas.
        // Antes era force ('all'): cada página/filtro visitado nos últimos
        // 20 min (gcTime) era recarregado a cada evento, mesmo fora da tela.
        refetch: true,
        ...options,
      });
    },
    [helper]
  );

  /**
   * Invalida apenas categorias
   * Usado após criar/editar/deletar categorias
   */
  const invalidateCategories = useCallback(
    async (options = {}) => {
      await helper.invalidate(queryKeys.categories, {
        refetch: true,
        ...options,
      });
    },
    [helper]
  );

  /**
   * Invalida apenas contas
   * Usado após editar saldo ou tipo de conta
   */
  const invalidateAccounts = useCallback(
    async (options = {}) => {
      await helper.invalidate(queryKeys.accounts, {
        refetch: true,
        ...options,
      });
    },
    [helper]
  );

  /**
   * Invalida tudo (após backup restore, import, etc.)
   */
  const invalidateAll = useCallback(
    async (options = {}) => {
      await helper.invalidateMultiple([
        queryKeys.transactionsBase,
        queryKeys.accounts,
        queryKeys.categories,
        queryKeys.creditBills(),
        queryKeys.periodClosures,
        queryKeys.chartOfAccounts,
      ], {
        parallel: true,
        refetch: true,
        ...options,
      });
    },
    [helper]
  );

  return {
    invalidateTransactions,
    invalidateCategories,
    invalidateAccounts,
    invalidateAll,
    // Helper direto para casos especiais
    helper,
  };
}

/**
 * Legacy support: Função para refetch com delay (mantém compatibilidade)
 */
export function refetchWithDelay(
  queryClient: ReturnType<typeof useQueryClient>,
  queryKeysToFetch: readonly (readonly unknown[])[]
): void {
  const helper = new QueryInvalidationHelper(queryClient);
  
  // Usa delay padrão de 10ms
  queryKeysToFetch.forEach(key => {
    helper.invalidate(key, { delay: 10, refetch: true }).catch(err => {
      console.error('Error refetching query:', key, err);
    });
  });
}
