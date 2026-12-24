import { useCallback } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/useAuth';
import { useQueryInvalidation } from '@/hooks/useQueryInvalidation';
import { notifyFixedTransactionsChange } from '@/hooks/useFixedTransactions';
import { offlineDatabase } from '@/lib/offlineDatabase';
import type { TransactionInput, TransactionUpdate, Account, Category, Transaction } from '@/types';
import { logger } from '@/lib/logger';
import { queryKeys } from '@/lib/queryClient';
import type { EditScope } from '@/components/transactions/TransactionScopeDialog';
import { getErrorMessage } from '@/lib/errorUtils';
import { generateUUID } from '@/lib/utils';
import { toLocalDateString, parseLocalDate } from '@/lib/dateUtils';
import { edgeFunctionErrorMessage } from '@/lib/edgeFunctionErrors';
import { isTransferLike } from '@/lib/transferFilterUtils';

type BalanceFields = Pick<Transaction, 'amount' | 'type' | 'status' | 'account_id'>;

/** Efeito no saldo (REAIS, com sinal): só lançamento concluído conta. */
function balanceEffect(t: Pick<Transaction, 'amount' | 'type' | 'status'>): number {
  if (t.status !== 'completed') {return 0;}
  if (t.type === 'expense') {return -Math.abs(t.amount);}
  if (t.type === 'income') {return Math.abs(t.amount);}
  return 0;
}

/**
 * Variação de saldo por conta ao editar um lançamento (atualização otimista).
 * O banco grava despesa com valor NEGATIVO; antes o cálculo tratava o valor
 * como positivo e o saldo na tela andava para o lado errado até recarregar.
 */
export function optimisticBalanceDelta(
  original: BalanceFields,
  updates: Partial<BalanceFields>,
): Map<string, number> {
  const next: BalanceFields = {
    amount: updates.amount ?? original.amount,
    type: updates.type ?? original.type,
    status: updates.status ?? original.status,
    account_id: updates.account_id ?? original.account_id,
  };
  const delta = new Map<string, number>();
  const add = (id: string, v: number) => { if (v !== 0) {delta.set(id, (delta.get(id) ?? 0) + v);} };
  add(original.account_id, -balanceEffect(original));
  add(next.account_id, balanceEffect(next));
  for (const [id, v] of delta) {
    const rounded = Math.round(v * 100) / 100;
    if (rounded === 0) {delta.delete(id);} else {delta.set(id, rounded);}
  }
  return delta;
}

export function useTransactionMutations() {
  const { user } = useAuth();
  const { toast } = useToast();
  const { invalidateTransactions, helper } = useQueryInvalidation();
  const queryClient = helper.queryClient;





  const handleAddTransaction = useCallback(async (transactionData: TransactionInput) => {
    if (!user) {return;}
    
    // Snapshot for rollback
    const previousAccounts = queryClient.getQueryData<Account[]>(queryKeys.accounts);
    const previousTransactions = queryClient.getQueriesData({ queryKey: queryKeys.transactionsBase });

    try {
      // 1. Optimistic Update: Accounts Balance
      if (previousAccounts) {
        queryClient.setQueryData<Account[]>(queryKeys.accounts, (old) => {
          if (!old) {return [];}
          return old.map(acc => {
            if (acc.id === transactionData.account_id) {
              let newBalance = acc.balance;
              if (transactionData.type === 'expense') {
                newBalance -= transactionData.amount;
              } else if (transactionData.type === 'income') {
                newBalance += transactionData.amount;
              }
              // Note: Transfers might need handling if they affect two accounts, 
              // but TransactionInput usually targets one account context here.
              return { ...acc, balance: newBalance };
            }
            return acc;
          });
        });
      }

      // 2. Optimistic Update: Transactions List
      const tempId = generateUUID();
      const categories = queryClient.getQueryData<Category[]>(queryKeys.categories) || [];
      const accounts = queryClient.getQueryData<Account[]>(queryKeys.accounts) || [];
      
      const category = categories.find(c => c.id === transactionData.category_id);
      const account = accounts.find(a => a.id === transactionData.account_id);

      const optimisticTransaction: Transaction = {
        id: tempId,
        description: transactionData.description,
        amount: transactionData.amount,
        date: transactionData.date, // Date object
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
        to_account: null, // Simplified
        installments: 1,
        current_installment: 1,
        is_recurring: false,
        is_fixed: false,
        user_id: user.id
      };

      // Update all transaction lists
      queryClient.setQueriesData({ queryKey: queryKeys.transactionsBase }, (oldData: unknown) => {
        if (!oldData) {return [optimisticTransaction];}
        if (Array.isArray(oldData)) {
          // Prepend to list
          return [optimisticTransaction, ...oldData];
        }
        // If it's a paginated response (infinite query), it might be different structure
        // But useTransactions returns array.
        return oldData;
      });

      const payload = {
        ...(transactionData.clientId ? { client_id: transactionData.clientId } : {}),
        transaction: {
          description: transactionData.description,
          amount: transactionData.amount,
          date: toLocalDateString(transactionData.date),
          type: transactionData.type,
          category_id: transactionData.category_id,
          account_id: transactionData.account_id,
          status: transactionData.status,
          invoice_month: transactionData.invoiceMonth || null,
          invoice_month_overridden: !!transactionData.invoiceMonth,
        }
      };

      const { data: responseData, error } = await supabase.functions.invoke('atomic-transaction', {
        body: payload
      });

      const response = { data: responseData, error };

      if (response.error) {
        logger.error('🚨 ERRO 400 - Detalhes:', JSON.stringify({
          message: response.error.message,
          context: response.error.context,
          details: response.error,
          responseData: response.data
        }, null, 2));
        const { error } = response;
        const errorMessage = getErrorMessage(error);
        if (errorMessage.includes('Credit limit exceeded')) {
          // ... existing error handling ...
          const match = errorMessage.match(/Available: ([\d.-]+).*Limit: ([\d.]+).*Used: ([\d.]+).*Requested: ([\d.]+)/);
          
          let friendlyMessage = 'Limite do cartão de crédito excedido. ';
          if (match) {
            const available = (parseFloat(match[1]) / 100).toFixed(2);
            const limit = (parseFloat(match[2]) / 100).toFixed(2);
            const used = (parseFloat(match[3]) / 100).toFixed(2);
            const requested = (parseFloat(match[4]) / 100).toFixed(2);
            
            friendlyMessage += `Disponível: R$ ${available} | Limite: R$ ${limit} | Usado: R$ ${used} | Solicitado: R$ ${requested}`;
          } else {
            friendlyMessage += 'Reduza o valor do lançamento, aumente o limite do cartão ou faça um pagamento.';
          }
          
          toast({
            title: 'Limite de crédito excedido',
            description: friendlyMessage,
            variant: 'destructive',
          });
          throw error; // Trigger rollback
        }
        // Mensagem real do servidor (ex.: período fechado), não o genérico "non-2xx"
        throw new Error(await edgeFunctionErrorMessage(error, 'Falha ao salvar o lançamento'));
      }



      // ✅ Invalidação imediata dispara refetch automático sem delay
      await invalidateTransactions();
      
      // ✅ CRÍTICO: Notificar mudança em transações fixas (provisões) para recálculo do dashboard
      // Quando adiciona um lançamento, precisa atualizar os cálculos de provisões
      notifyFixedTransactionsChange();
    } catch (error: unknown) {
      // Rollback
      if (previousAccounts) {
        queryClient.setQueryData(queryKeys.accounts, previousAccounts);
      }
      // Rollback transactions
      previousTransactions.forEach(([queryKey, data]) => {
        queryClient.setQueryData(queryKey, data);
      });

      logger.error('Error adding transaction:', error);
      const errorMessage = getErrorMessage(error);
      // Only show toast if not already shown (credit limit)
      if (!errorMessage.includes('Credit limit exceeded')) {
         toast({
          title: 'Erro',
          description: errorMessage,
          variant: 'destructive',
        });
      }
      throw error;
    }
  }, [user, queryClient, toast]);

  const handleEditTransaction = useCallback(async (
    updatedTransaction: TransactionUpdate,
    editScope?: EditScope
  ) => {
    if (!user) {return;}

    // Snapshot
    const previousAccounts = queryClient.getQueryData<Account[]>(queryKeys.accounts);
    const previousTransactions = queryClient.getQueriesData({ queryKey: queryKeys.transactionsBase });

    // Find original transaction to calculate diffs (moved outside scope so it's available later)
    let originalTransaction: Transaction | undefined;
    
    // Search in cache
    for (const [_, data] of previousTransactions) {
      if (Array.isArray(data)) {
        const found = data.find((t: any) => t.id === updatedTransaction.id);
        if (found) {
          originalTransaction = found;
          break;
        }
      }
    }

    try {
      // ✅ FIX: Update otimista para TODAS as queries, não apenas 'current' scope
      // Isso garante que Dashboard, Analytics e Lista sejam atualizados imediatamente
      if (!editScope || editScope === 'current') {
        if (originalTransaction) {
          // 1. Update Accounts
          // Transferência / pagamento de fatura mexe em DUAS contas: o saldo
          // certo vem do servidor logo depois (invalidateTransactions).
          if (previousAccounts && !isTransferLike(originalTransaction)) {
            const delta = optimisticBalanceDelta(originalTransaction, updatedTransaction);
            queryClient.setQueryData<Account[]>(queryKeys.accounts, (old) => {
              if (!old) {return [];}
              // Objetos novos: o snapshot (previousAccounts) é usado no rollback
              return old.map((acc) => (delta.has(acc.id) ? { ...acc, balance: acc.balance + (delta.get(acc.id) ?? 0) } : acc));
            });
          }

          // 2. ✅ FIX CRÍTICO: Update Transaction em TODAS as queries de transações
          // Usa setQueriesData para atualizar todas as variações (filtradas, não filtradas, etc)
          queryClient.setQueriesData({ queryKey: queryKeys.transactionsBase }, (oldData: any) => {
            if (!oldData || !Array.isArray(oldData)) {return oldData;}
            return oldData.map((tx: any) => {
              if (tx.id === updatedTransaction.id) {
                 return {
                   ...tx,
                   ...updatedTransaction,
                   date: updatedTransaction.date ? parseLocalDate(updatedTransaction.date) : tx.date,
                   updated_at: new Date().toISOString(), // ✅ Atualiza timestamp para forçar re-render
                 };
              }
              return tx;
            });
          });
        }
      }

      const updates: Partial<TransactionUpdate> = {};
      
      if (updatedTransaction.description !== undefined) {
        updates.description = updatedTransaction.description;
      }
      if (updatedTransaction.amount !== undefined) {
        updates.amount = updatedTransaction.amount;
      }
      if (updatedTransaction.date !== undefined) {
        updates.date = typeof updatedTransaction.date === 'string'
          ? updatedTransaction.date
          : toLocalDateString(updatedTransaction.date);
      }
      if (updatedTransaction.type !== undefined) {
        updates.type = updatedTransaction.type;
      }
      if (updatedTransaction.category_id !== undefined) {
        updates.category_id = updatedTransaction.category_id;
      }
      if (updatedTransaction.account_id !== undefined) {
        updates.account_id = updatedTransaction.account_id;
      }
      if (updatedTransaction.status !== undefined) {
        updates.status = updatedTransaction.status;
      }
      if (updatedTransaction.invoice_month !== undefined) {
        updates.invoice_month = updatedTransaction.invoice_month || null;
      }
      if ((updatedTransaction as any).invoice_month_overridden !== undefined) {
        (updates as any).invoice_month_overridden = (updatedTransaction as any).invoice_month_overridden;
      }

      const { error } = await supabase.functions.invoke('atomic-edit-transaction', {
        body: {
          transaction_id: updatedTransaction.id,
          updates,
          scope: editScope || 'current',
        }
      });

      if (error) {throw new Error(await edgeFunctionErrorMessage(error, 'Falha ao salvar a alteração'));}



      // ✅ Invalidação imediata dispara refetch automático sem delay
      await invalidateTransactions();
      
      // ✅ CRÍTICO: Notificar mudança em transações fixas (provisões) para recálculo do dashboard
      // Se editou um lançamento, os cálculos de provisões podem mudar
      // Se editou uma provisão, ela mesma precisa refetchar
      notifyFixedTransactionsChange();
    } catch (error: unknown) {
      // Rollback
      if (previousAccounts) {
        queryClient.setQueryData(queryKeys.accounts, previousAccounts);
      }
      previousTransactions.forEach(([queryKey, data]) => {
        queryClient.setQueryData(queryKey, data);
      });

      logger.error('Error updating transaction:', error);
      const errorMessage = getErrorMessage(error);
      toast({
        title: 'Erro',
        description: errorMessage,
        variant: 'destructive',
      });
      throw error;
    }
  }, [user, queryClient, toast]);

  const handleDeleteTransaction = useCallback(async (
    transactionId: string,
    editScope?: EditScope
  ) => {
    if (!user) {return;}

    logger.info('[Delete] Iniciando exclusão de transação:', { transactionId, editScope });

    // Snapshot
    const previousAccounts = queryClient.getQueryData<Account[]>(queryKeys.accounts);
    const previousTransactions = queryClient.getQueriesData({ queryKey: queryKeys.transactionsBase });

    try {
      // Optimistic Update
      if (!editScope || editScope === 'current') {
         let originalTransaction: Transaction | undefined;
         for (const [_, data] of previousTransactions) {
          if (Array.isArray(data)) {
            const found = data.find((t: any) => t.id === transactionId);
            if (found) {
              originalTransaction = found;
              break;
            }
          }
        }

        if (originalTransaction) {
          // Prevent deleting "Saldo Inicial"
          if (originalTransaction.description === 'Saldo Inicial') {
            toast({
              title: 'Ação não permitida',
              description: 'O saldo inicial não pode ser excluído. Edite a conta para alterar o saldo inicial.',
              variant: 'destructive',
            });
            return;
          }

           // 1. Update Accounts (Revert balance)
           if (previousAccounts) {
            queryClient.setQueryData<Account[]>(queryKeys.accounts, (old) => {
              if (!old) {return [];}
              return old.map(acc => {
                // Reverter saldo da conta de origem
                if (acc.id === originalTransaction!.account_id) {
                   if (originalTransaction!.type === 'expense') {acc.balance += Math.abs(originalTransaction!.amount);}
                   else if (originalTransaction!.type === 'income') {acc.balance -= Math.abs(originalTransaction!.amount);}
                }
                // Se for transferência, reverter saldo da conta de destino também
                if (originalTransaction!.to_account_id && acc.id === originalTransaction!.to_account_id) {
                  // A conta destino recebeu (income), então precisa remover
                  acc.balance -= Math.abs(originalTransaction!.amount);
                }
                return acc;
              });
            });
           }

           // 2. Remove from list (incluindo transação vinculada se for transferência)
           queryClient.setQueriesData({ queryKey: queryKeys.transactionsBase }, (oldData: any) => {
            if (!oldData || !Array.isArray(oldData)) {return oldData;}
            
            // Verificar se é transferência e tem linked_transaction_id
            const linkedId = originalTransaction!.linked_transaction_id;
            
            logger.info('[Delete] Filtrando cache local:', {
              transactionId,
              linkedId,
              hadLink: !!linkedId,
              totalBefore: oldData.length
            });
            
            const result = oldData.filter((tx: any) => {
              if (tx.id === transactionId) {
                logger.info('[Delete] Removendo transação principal:', transactionId);
                return false;
              }
              if (linkedId && tx.id === linkedId) {
                logger.info('[Delete] Removendo transação vinculada:', linkedId);
                return false;
              }
              return true;
            });
            
            logger.info('[Delete] Cache filtrado:', { totalAfter: result.length });
            return result;
          });
        }
      }

      // Usar função SQL atômica diretamente para evitar falhas de Edge Function / rate limit
      const { data: rpcData, error } = await supabase.rpc('atomic_delete_transaction', {
        p_user_id: user.id,
        p_transaction_id: transactionId,
        p_scope: editScope || 'current',
      });

      if (error) {
        const errorMessage = getErrorMessage(error);
        throw new Error(errorMessage || 'Erro ao excluir lançamento');
      }

      const record = rpcData && Array.isArray(rpcData)
        ? (rpcData[0] as { deleted_count?: number; success?: boolean; error_message?: string })
        : null;

      if (!record || record.success === false) {
        const serverMsg = record?.error_message;
        const notFound = !serverMsg || serverMsg === 'Transaction not found' || /não encontrad[oa]/i.test(serverMsg);
        const errorMsg = record?.error_message || 'Lançamento não encontrado ou já excluído';

        // Não encontrado = já excluído (a RPC busca por id + usuário).
        // NÃO apagar direto na tabela: isso removeria o lançamento sem ajustar
        // o saldo da conta (o saldo só é mantido pelas funções atômicas).
        if (notFound) {
          logger.warn(`[Delete] Transaction ${transactionId} not found via RPC — tratada como já excluída.`);
        } else {
          throw new Error(errorMsg);
        }
      }

      // ✅ Reembolsar provisão quando transação é deletada
      // Encontra a transação deletada para obter category_id e amount
      let originalTransaction: Transaction | undefined;
      for (const [_, data] of previousTransactions) {
        if (Array.isArray(data)) {
          const found = data.find((t: any) => t.id === transactionId);
          if (found) {
            originalTransaction = found;
            break;
          }
        }
      }



      // ✅ Invalidação imediata dispara refetch automático sem delay
      void queryClient.invalidateQueries({ queryKey: queryKeys.transactionsBase });
      void queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
      
      // ✅ CRÍTICO: Notificar mudança em transações fixas (provisões) para recálculo do dashboard
      // Quando deleta um lançamento, os cálculos de provisões mudam
      notifyFixedTransactionsChange();

      const deletedCount = record?.deleted_count ?? 1;

      toast({
        title: 'Sucesso',
        description: `${deletedCount} lançamento(s) excluído(s)`,
      });
    } catch (error: unknown) {
      // Rollback
      if (previousAccounts) {
        queryClient.setQueryData(queryKeys.accounts, previousAccounts);
      }
      previousTransactions.forEach(([queryKey, data]) => {
        queryClient.setQueryData(queryKey, data);
      });

      logger.error('Error deleting transaction:', error);
      const errorMessage = getErrorMessage(error);

      toast({
        title: 'Erro ao excluir',
        description: errorMessage,
        variant: 'destructive',
      });
      throw error;
    }
  }, [user, queryClient, toast]);
 
  return {
    handleAddTransaction,
    handleEditTransaction,
    handleDeleteTransaction,
  };
}
