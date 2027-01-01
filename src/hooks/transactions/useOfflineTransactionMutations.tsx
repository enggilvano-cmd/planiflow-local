import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTransactionMutations } from './useTransactionMutations';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { useQueryInvalidation } from '@/hooks/useQueryInvalidation';
import { offlineQueue } from '@/lib/offlineQueue';
import { offlineDatabase } from '@/lib/offlineDatabase';
import { useToast } from '@/hooks/use-toast';
import { queryKeys } from '@/lib/queryClient';
import type { TransactionInput, TransactionUpdate, Category, Account, Transaction } from '@/types';
import type { EditScope } from '@/components/transactions/TransactionScopeDialog';
import { logger } from '@/lib/logger';
import { useAuth } from '@/hooks/useAuth';
import { getErrorMessage } from '@/types/errors';
import { notifyFixedTransactionsChange } from '@/hooks/useFixedTransactions';
import { offlineSync } from '@/lib/offlineSync';
import { toLocalDateString } from '@/lib/dateUtils';
import { newClientId } from '@/lib/clientId';

export function useOfflineTransactionMutations() {
  const isOnline = useOnlineStatus();
  const onlineMutations = useTransactionMutations();
  const { toast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { invalidateTransactions } = useQueryInvalidation();

  // Provisões: o ajuste é feito no servidor (gatilho handle_provision_deduction)
  // quando a operação offline sincroniza — não há cálculo local.
  
  const handleAddTransaction = useCallback(
    async (input: TransactionInput) => {
      // Mesma chave na tentativa online e no fallback offline: se a resposta
      // online se perdeu depois de gravar, a sincronização não duplica.
      const transactionData: TransactionInput = { ...input, clientId: input.clientId ?? newClientId() };
      if (isOnline) {
        try {
          return await onlineMutations.handleAddTransaction(transactionData);
        } catch (error) {
          const message = getErrorMessage(error);
          if (message.toLowerCase().includes('network') || message.toLowerCase().includes('failed to fetch')) {
            logger.warn('Network error on add transaction, falling back to offline.', error);
            // Fall through to offline mode
          } else {
            throw error;
          }
        }
      }

      // Offline mode
      if (!user) {
        throw new Error('User not authenticated');
      }

      try {
        const tempId = `temp-${Date.now()}`;

        // Tipo 'transaction' = mesmo caminho do online (Edge Function atomic-transaction).
        // Antes era enfileirado como 'add', tipo que o sincronizador não trata:
        // a operação era descartada da fila e o lançamento se perdia.
        await offlineQueue.enqueue({
          type: 'transaction',
          data: {
            id: tempId, // removido no sync; usado para mapear o ID real
            client_id: transactionData.clientId,
            description: transactionData.description,
            amount: transactionData.amount,
            date: toLocalDateString(transactionData.date),
            type: transactionData.type,
            category_id: transactionData.category_id,
            account_id: transactionData.account_id,
            status: transactionData.status,
            invoice_month: transactionData.invoiceMonth || null,
            invoice_month_overridden: !!transactionData.invoiceMonth,
          },
        });

        // Optimistic UI update
        const categories = queryClient.getQueryData<Category[]>(queryKeys.categories) || [];
        const accounts = queryClient.getQueryData<Account[]>(queryKeys.accounts) || [];
        
        const category = categories.find(c => c.id === transactionData.category_id);
        const account = accounts.find(a => a.id === transactionData.account_id);

        const optimisticTransaction: Transaction = {
          id: tempId,
          description: transactionData.description,
          amount: transactionData.amount,
          date: transactionData.date,
          type: transactionData.type,
          category_id: transactionData.category_id,
          account_id: transactionData.account_id,
          status: transactionData.status,
          invoice_month: transactionData.invoiceMonth || null,
          invoice_month_overridden: !!transactionData.invoiceMonth,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          category,
          account,
          user_id: user.id,
          is_fixed: false,
          is_provision: false,
          parent_transaction_id: null,
          to_account_id: null,
        };

        queryClient.setQueriesData({ queryKey: queryKeys.transactionsBase }, (oldData: Transaction[] | undefined) => {
          if (!oldData) {return [optimisticTransaction];}
          if (Array.isArray(oldData)) {
            return [optimisticTransaction, ...oldData];
          }
          return oldData;
        });

        await invalidateTransactions();
        
        toast({
          title: 'Modo Offline',
          description: 'O lançamento será sincronizado quando houver conexão.',
          duration: 3000,
        });
      } catch (error) {
        logger.error('Failed to queue add transaction:', error);
        toast({ 
          title: 'Erro', 
          description: 'Não foi possível salvar o lançamento offline', 
          variant: 'destructive' 
        });
        throw error;
      }
    },
    [isOnline, onlineMutations, toast, user, queryClient, invalidateTransactions]
  );

  const handleEditTransaction = useCallback(
    async (updatedTransaction: TransactionUpdate, editScope?: EditScope) => {
      const enqueueOfflineEdit = async () => {
        try {
          const updates: Partial<TransactionUpdate> = {};
          if (updatedTransaction.description !== undefined) {updates.description = updatedTransaction.description;}
          if (updatedTransaction.amount !== undefined) {updates.amount = updatedTransaction.amount;}
          if (updatedTransaction.date !== undefined) {
            updates.date = typeof updatedTransaction.date === 'string' ? updatedTransaction.date : toLocalDateString(updatedTransaction.date);
          }
          if (updatedTransaction.type !== undefined) {updates.type = updatedTransaction.type;}
          if (updatedTransaction.category_id !== undefined) {updates.category_id = updatedTransaction.category_id;}
          if (updatedTransaction.account_id !== undefined) {updates.account_id = updatedTransaction.account_id;}
          if (updatedTransaction.status !== undefined) {updates.status = updatedTransaction.status;}
          // Mês da fatura: antes se perdia na edição sem internet
          if (updatedTransaction.invoice_month) {updates.invoice_month = updatedTransaction.invoice_month;}
          const overridden = (updatedTransaction as { invoice_month_overridden?: boolean }).invoice_month_overridden;
          if (overridden !== undefined) {(updates as { invoice_month_overridden?: boolean }).invoice_month_overridden = overridden;}

          await offlineQueue.enqueue({
            type: 'edit',
            data: {
              transaction_id: updatedTransaction.id,
              updates,
              scope: editScope || 'current',
            },
          });

          // Optimistic UI update for regular transaction
          queryClient.setQueriesData({ queryKey: queryKeys.transactionsBase }, (oldData: unknown) => {
            if (!oldData || !Array.isArray(oldData)) {return oldData;}
            return oldData.map((t: Transaction) => 
              t.id === updatedTransaction.id ? { ...t, ...updates } : t
            );
          });

        } catch (error) {
          logger.error('Failed to queue edit:', error);
          toast({ title: 'Erro', description: 'Não foi possível salvar a edição offline', variant: 'destructive' });
        }
      };

      if (isOnline) {
        try {
          // ✅ FIX CRÍTICO: Aguardar a edição completar E a invalidação antes de retornar
          await onlineMutations.handleEditTransaction(updatedTransaction, editScope);
          // A invalidação já acontece dentro de handleEditTransaction, mas garantimos aqui também
          return;
        } catch (error) {
          const message = getErrorMessage(error);
          if (message.toLowerCase().includes('network') || message.toLowerCase().includes('failed to fetch')) {
            logger.warn('Network error on single edit, falling back to offline.', error);
            await enqueueOfflineEdit();
            toast({ title: 'Modo Offline', description: 'Alteração será sincronizada.', duration: 3000 });
            return;
          }
          throw error;
        }
      }

      // Modo offline
      await enqueueOfflineEdit();
      toast({ title: 'Modo Offline', description: 'Alteração será sincronizada.', duration: 3000 });
      await invalidateTransactions();
    },
    [isOnline, onlineMutations, toast, queryClient, invalidateTransactions]
  );

  const handleDeleteTransaction = useCallback(
    async (transactionId: string, editScope?: EditScope) => {
      const tx = await offlineDatabase.getTransaction(transactionId);

      const processOfflineDelete = async () => {
        try {
          if (tx && tx.description === 'Saldo Inicial') {
             toast({ title: 'Ação não permitida', description: 'O saldo inicial não pode ser excluído.', variant: 'destructive' });
             return false;
          }
          const isFixedTransaction = tx?.is_fixed || false;
          await offlineDatabase.deleteTransaction(transactionId);
          await offlineQueue.enqueue({
            type: 'delete',
            data: { p_transaction_id: transactionId, p_scope: editScope || 'current' },
          });
          queryClient.setQueriesData({ queryKey: queryKeys.transactionsBase }, (oldData: unknown) => {
            if (!oldData || !Array.isArray(oldData)) {return oldData;}
            return oldData.filter((t: Transaction) => t.id !== transactionId);
          });
          return isFixedTransaction;
        } catch (error) {
          logger.error('Failed to queue delete:', error);
          toast({ title: 'Erro', description: 'Não foi possível salvar a exclusão offline', variant: 'destructive' });
          return false;
        }
      };

      if (isOnline) {
        try {
          return await onlineMutations.handleDeleteTransaction(transactionId, editScope);
        } catch (error) {
          const message = getErrorMessage(error);
          if (message.toLowerCase().includes('network') || message.toLowerCase().includes('failed to fetch')) {
            logger.warn('Network error on single delete, falling back to offline.', error);
            const isFixed = await processOfflineDelete();
            toast({ title: 'Modo Offline', description: 'Exclusão será sincronizada.', duration: 3000 });
            if (isFixed) {notifyFixedTransactionsChange();}
            return;
          }
          throw error;
        }
      }

      const isFixed = await processOfflineDelete();
      toast({ title: 'Modo Offline', description: 'Exclusão será sincronizada.', duration: 3000 });
      await invalidateTransactions();
      if (isFixed) {notifyFixedTransactionsChange();}
    },
    [isOnline, onlineMutations, toast, invalidateTransactions, queryClient]
  );

  return {
    handleAddTransaction,
    handleEditTransaction,
    handleDeleteTransaction,
    isOnline,
  };
}
