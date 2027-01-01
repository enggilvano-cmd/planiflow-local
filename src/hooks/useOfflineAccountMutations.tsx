import { useCallback } from 'react';
import { useOnlineStatus } from './useOnlineStatus';
import { useQueryInvalidation } from '@/hooks/useQueryInvalidation';
import { offlineQueue } from '@/lib/offlineQueue';
import { offlineDatabase } from '@/lib/offlineDatabase';
import { useToast } from '@/hooks/use-toast';
import { logger } from '@/lib/logger';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from './useAuth';
import { queryKeys } from '@/lib/queryClient';
import { getErrorMessage } from '@/types/errors';
import type { Account, Transaction } from '@/types';
import { toLocalDateString, parseLocalDate } from '@/lib/dateUtils';

// Interface para dados de criação de conta
interface AccountCreateData {
  name: string;
  type: 'checking' | 'savings' | 'credit' | 'investment' | 'meal_voucher';
  balance?: number;
  color?: string;
  credit_limit?: number;
  due_date?: number;
  closing_date?: number;
}

export function useOfflineAccountMutations() {
  const isOnline = useOnlineStatus();
  const { toast } = useToast();
  const { user } = useAuth();
  const { invalidateAccounts, helper } = useQueryInvalidation();
  const queryClient = helper.queryClient;

  const processOfflineAdd = useCallback(async (accountData: AccountCreateData) => {
    try {
      const tempId = `temp-${Date.now()}`;
      const newAccount: Account = {
        id: tempId,
        user_id: user?.id || 'offline-user',
        name: accountData.name,
        type: accountData.type,
        balance: accountData.balance || 0,
        initial_balance: accountData.balance ? Math.round((accountData.balance) * 100) : 0,
        color: accountData.color || '#6b7280',
        credit_limit: accountData.credit_limit,
        due_date: accountData.due_date,
        closing_date: accountData.closing_date,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      // 1. Queue operation
      await offlineQueue.enqueue({
        type: 'add_account',
        data: { ...accountData, id: tempId }, // Include temp ID for mapping
      });

      // Note: No need to create initial balance transaction
      // The balance is already set directly in the account record
      // and initial_balance field stores the starting balance

      // 2. Update local DB (Optimistic UI)
      await offlineDatabase.saveAccounts([newAccount]);

      // 3. Update React Query Cache (Accounts)
      queryClient.setQueryData<Account[]>(queryKeys.accounts, (old) => {
        return [newAccount, ...(old || [])];
      });

      toast({
        title: 'Conta criada offline',
        description: 'Será sincronizada quando você voltar online.',
        duration: 3000,
      });

      logger.info('Account add queued for offline sync');
    } catch (error) {
      logger.error('Failed to queue account add:', error);
      toast({
        title: 'Erro',
        description: 'Não foi possível registrar a conta offline.',
        variant: 'destructive',
      });
      throw error;
    }
  }, [user, queryClient, toast]);

  const handleAddAccount = useCallback(async (accountData: {
    name: string;
    type: 'checking' | 'savings' | 'credit' | 'investment';
    balance?: number;
    color?: string;
    credit_limit?: number;
    due_date?: number;
    closing_date?: number;
  }) => {
    if (isOnline) {
      // Online: usar lógica normal
      if (!user) {return;}
      try {
        // 1. Insert Account
        let newAccount;
        try {
          const { data, error } = await supabase
            .from('accounts')
            .insert({
              name: accountData.name,
              type: accountData.type,
              balance: accountData.balance || 0,
              initial_balance: accountData.balance ? Math.round((accountData.balance) * 100) : 0,
              color: accountData.color || '#6b7280',
              credit_limit: accountData.credit_limit,
              due_date: accountData.due_date,
              closing_date: accountData.closing_date,
              user_id: user.id,
            })
            .select()
            .single();
            
          if (error) {throw error;}
          newAccount = data;
        } catch (insertError: any) {
          // Fallback: If initial_balance column doesn't exist yet, try inserting without it
          if (insertError.message?.includes('initial_balance') || insertError.code === '42703') {
             logger.warn('Column initial_balance missing, falling back to legacy insert');
             const { data, error } = await supabase
              .from('accounts')
              .insert({
                name: accountData.name,
                type: accountData.type,
                balance: accountData.balance || 0,
                color: accountData.color || '#6b7280',
                credit_limit: accountData.credit_limit,
                due_date: accountData.due_date,
                closing_date: accountData.closing_date,
                user_id: user.id,
              })
              .select()
              .single();
              
             if (error) {throw error;}
             newAccount = data;
          } else {
            throw insertError;
          }
        }

        // Note: No need to create initial balance transaction
        // The balance is already set directly in the account record
        // and initial_balance field stores the starting balance

        void queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
        toast({
          title: 'Sucesso',
          description: 'Conta criada com sucesso',
        });
      } catch (error: unknown) {
        const message = getErrorMessage(error);
        if (message.toLowerCase().includes('failed to fetch') || 
            message.toLowerCase().includes('network request failed') ||
            message.toLowerCase().includes('connection error')) {
          logger.warn('Network error during account creation, falling back to offline mode');
          await processOfflineAdd(accountData);
          return;
        }

        logger.error('Error adding account:', error);
        toast({
          title: 'Erro',
          description: message || 'Erro ao criar conta',
          variant: 'destructive',
        });
        throw error;
      }
      return;
    }

    await processOfflineAdd(accountData);
  }, [isOnline, user, queryClient, toast, processOfflineAdd]);

  const processOfflineEdit = useCallback(async (accountId: string, accountData: Partial<Account>) => {
    try {
      // 1. Queue operation
      await offlineQueue.enqueue({
        type: 'edit_account',
        data: {
          account_id: accountId,
          updates: accountData,
        }
      });

      // Check if balance is being updated
      const newInitialBalance = accountData.initial_balance !== undefined ? accountData.initial_balance : accountData.balance;

      if (newInitialBalance != null) {
          // Find the "Saldo Inicial" transaction for this account
          const transactions = await offlineDatabase.getTransactions(user?.id || '');
          const initialTx = transactions.find(t => t.account_id === accountId && t.description === 'Saldo Inicial');
          
          const isIncome = newInitialBalance > 0;
          const amount = Math.abs(newInitialBalance);
          const txUpdates = {
              amount: amount,
              type: isIncome ? 'income' : 'expense',
          };

          if (initialTx) {
              // Queue update for existing transaction
              await offlineQueue.enqueue({
                  type: 'edit',
                  data: {
                      id: initialTx.id,
                      updates: txUpdates
                  }
              });
              
              // Update local DB for transaction
              const updatedTx = { ...initialTx, ...txUpdates, updated_at: new Date().toISOString() };
              await offlineDatabase.saveTransactions([updatedTx as unknown as Transaction]);
              
              // Update React Query Cache for transactions
              queryClient.setQueriesData({ queryKey: queryKeys.transactionsBase }, (oldData: Transaction[] | undefined) => {
                  if (!oldData) {return oldData;}
                  if (Array.isArray(oldData)) {
                      return oldData.map((t) => t.id === initialTx.id ? updatedTx : t);
                  }
                  return oldData;
              });

          } else if (newInitialBalance !== 0) {
              // Create new transaction if it doesn't exist
              const txTempId = `temp-tx-${Date.now()}`;
              const newTx: Transaction = {
                  id: txTempId,
                  user_id: user?.id || 'offline-user',
                  description: 'Saldo Inicial',
                  amount: isIncome ? amount : -amount,
                  date: parseLocalDate(toLocalDateString(new Date())),
                  type: isIncome ? 'income' : 'expense',
                  category_id: null,
                  account_id: accountId,
                  status: 'completed',
                  created_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                  invoice_month: null,
                  invoice_month_overridden: false,
                  is_fixed: false,
                  is_provision: false,
                  parent_transaction_id: null,
                  to_account_id: null,
              };

              await offlineQueue.enqueue({
                  type: 'transaction',
                  data: {
                      // ID da cópia local: liga ao lançamento real e permite removê-la depois
                      id: txTempId,
                      description: 'Saldo Inicial',
                      amount: amount,
                      date: toLocalDateString(new Date()),
                      type: isIncome ? 'income' : 'expense',
                      account_id: accountId,
                      status: 'completed',
                      category_id: null
                  }
              });

              await offlineDatabase.saveTransactions([newTx]);
              
              queryClient.setQueriesData({ queryKey: queryKeys.transactionsBase }, (oldData: Transaction[] | undefined) => {
                  if (!oldData) {return [newTx];}
                  if (Array.isArray(oldData)) {
                      return [newTx, ...oldData];
                  }
                  return oldData;
              });
          }
      }

      // 2. Update local DB (Optimistic UI)
      const existingAccounts = await offlineDatabase.getAccounts(user?.id || '');
      const accountToUpdate = existingAccounts.find(a => a.id === accountId);
      
      if (accountToUpdate) {
        const updatedAccount = { ...accountToUpdate, ...accountData, updated_at: new Date().toISOString() };
        await offlineDatabase.saveAccounts([updatedAccount]);

        // 3. Update React Query Cache
        queryClient.setQueryData<Account[]>(queryKeys.accounts, (old) => {
          if (!old) {return old;}
          return old.map(acc => acc.id === accountId ? updatedAccount : acc);
        });
      }

      toast({
        title: 'Edição registrada offline',
        description: 'Será sincronizada quando você voltar online.',
        duration: 3000,
      });

      logger.info('Account edit queued for offline sync');
    } catch (error) {
      logger.error('Failed to queue account edit:', error);
      toast({
        title: 'Erro',
        description: 'Não foi possível registrar a edição offline.',
        variant: 'destructive',
      });
      throw error;
    }
  }, [user, queryClient, toast]);

  const handleEditAccount = useCallback(async (accountId: string, accountData: {
    name?: string;
    type?: 'checking' | 'savings' | 'credit' | 'investment';
    balance?: number;
    initial_balance?: number;
    color?: string;
    credit_limit?: number;
    due_date?: number;
    closing_date?: number;
  }) => {
    if (isOnline) {
      // Online: usar lógica normal
      if (!user) {return;}
      try {
        // Separate balance update from other updates
        const { balance, initial_balance, ...otherUpdates } = accountData;
        
        // Use initial_balance if provided, otherwise fallback to balance (legacy)
        const newInitialBalance = initial_balance !== undefined ? initial_balance : balance;

        // 1. Update Account properties
        const updatesToSave: any = { ...otherUpdates };
        if (newInitialBalance !== undefined) {
            updatesToSave.initial_balance = newInitialBalance;
        }

        if (Object.keys(updatesToSave).length > 0) {
            try {
              const { error } = await supabase
                .from('accounts')
                .update(updatesToSave)
                .eq('id', accountId)
                .eq('user_id', user.id);

              if (error) {throw error;}
            } catch (updateError: any) {
               // Fallback: If initial_balance column doesn't exist yet, try updating without it
               if ((updateError.message?.includes('initial_balance') || updateError.code === '42703') && updatesToSave.initial_balance !== undefined) {
                  logger.warn('Column initial_balance missing, falling back to legacy update');
                  delete updatesToSave.initial_balance;
                  
                  if (Object.keys(updatesToSave).length > 0) {
                    const { error } = await supabase
                      .from('accounts')
                      .update(updatesToSave)
                      .eq('id', accountId)
                      .eq('user_id', user.id);
                      
                    if (error) {throw error;}
                  }
               } else {
                 throw updateError;
               }
            }
        }

        // 2. Handle Balance Update via Transaction (Saldo Inicial)
        if (newInitialBalance !== undefined) {
            const { data: txs } = await supabase
                .from('transactions')
                .select('id')
                .eq('account_id', accountId)
                .eq('description', 'Saldo Inicial')
                .limit(1);
            
            const isIncome = newInitialBalance > 0;
            const amount = Math.abs(newInitialBalance);
            const txData = {
                amount: amount,
                type: isIncome ? 'income' : 'expense',
            };

            if (txs && txs.length > 0) {
                // eslint-disable-next-line no-restricted-syntax -- edição do Saldo Inicial; seguido de recalculate_account_balance
                const { error: txError } = await supabase
                    .from('transactions')
                    .update(txData as any)
                    .eq('id', txs[0].id);
                if (txError) {logger.error('Failed to update initial balance transaction', txError);}
                // Não há trigger de saldo em `transactions`: recalcula a partir das concluídas
                const { error: recalcError } = await supabase.rpc('recalculate_account_balance', { p_account_id: accountId });
                if (recalcError) {logger.error('Failed to recalculate account balance', recalcError);}
            } else if (newInitialBalance !== 0) {
                const { error: txError } = await supabase.rpc('atomic_create_transaction', {
                    p_user_id: user.id,
                    p_description: 'Saldo Inicial',
                    p_amount: amount,
                    p_date: toLocalDateString(new Date()),
                    p_type: isIncome ? 'income' : 'expense',
                    // o banco aceita NULL; o gerador de tipos do Supabase não expressa isso
                    p_category_id: null as unknown as string,
                    p_account_id: accountId,
                    p_status: 'completed'
                });

                if (txError) {
                    logger.error('Failed to create initial balance transaction', txError);
                    toast({
                        title: 'Aviso',
                        description: 'Saldo atualizado, mas houve erro ao registrar o lançamento de histórico.',
                        variant: 'default'
                    });
                }
            }
        }

        void queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
        await invalidateAccounts();
        toast({
          title: 'Sucesso',
          description: 'Conta atualizada com sucesso',
        });
      } catch (error: unknown) {
        const message = getErrorMessage(error);
        if (message.toLowerCase().includes('failed to fetch') || 
            message.toLowerCase().includes('network request failed') ||
            message.toLowerCase().includes('connection error')) {
          logger.warn('Network error during account update, falling back to offline mode');
          await processOfflineEdit(accountId, accountData);
          return;
        }

        logger.error('Error updating account:', error);
        toast({
          title: 'Erro',
          description: message || 'Erro ao atualizar conta',
          variant: 'destructive',
        });
        throw error;
      }
      return;
    }

    await processOfflineEdit(accountId, accountData);
  }, [isOnline, user, queryClient, toast, processOfflineEdit]);

  const processOfflineDelete = useCallback(async (accountId: string) => {
    try {
      // 1. Queue operation
      await offlineQueue.enqueue({
        type: 'delete_account',
        data: {
          account_id: accountId,
        }
      });

      // 2. Update React Query Cache (Optimistic UI)
      queryClient.setQueryData<Account[]>(queryKeys.accounts, (old) => {
        if (!old) {return old;}
        return old.filter(acc => acc.id !== accountId);
      });

      toast({
        title: 'Exclusão registrada offline',
        description: 'Será sincronizada quando você voltar online.',
        duration: 3000,
      });

      logger.info('Account deletion queued for offline sync');
    } catch (error) {
      logger.error('Failed to queue account deletion:', error);
      toast({
        title: 'Erro',
        description: 'Não foi possível registrar a exclusão offline.',
        variant: 'destructive',
      });
      throw error;
    }
  }, [queryClient, toast]);

  const handleDeleteAccount = useCallback(async (accountId: string) => {
    if (isOnline) {
      // Online: usar lógica normal
      if (!user) {return;}
      try {
        const { error } = await supabase
          .from('accounts')
          .delete()
          .eq('id', accountId)
          .eq('user_id', user.id);

        if (error) {throw error;}

        void queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
        toast({
          title: 'Sucesso',
          description: 'Conta excluída com sucesso',
        });
      } catch (error: unknown) {
        const message = getErrorMessage(error);
        if (message.toLowerCase().includes('failed to fetch') || 
            message.toLowerCase().includes('network request failed') ||
            message.toLowerCase().includes('connection error')) {
          logger.warn('Network error during account deletion, falling back to offline mode');
          await processOfflineDelete(accountId);
          return;
        }

        logger.error('Error deleting account:', error);
        toast({
          title: 'Erro',
          description: message || 'Erro ao excluir conta',
          variant: 'destructive',
        });
        throw error;
      }
      return;
    }

    await processOfflineDelete(accountId);
  }, [isOnline, user, queryClient, toast, processOfflineDelete]);

  return {
    handleAddAccount,
    handleEditAccount,
    handleDeleteAccount,
  };
}
