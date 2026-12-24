import { useCallback } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/useAuth';
import { useQueryInvalidation } from '@/hooks/useQueryInvalidation';
import type { InstallmentTransactionInput } from '@/types';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/errorUtils';
import { toLocalDateString } from '@/lib/dateUtils';

export function useInstallmentMutations() {
  const { user } = useAuth();
  const { toast } = useToast();
  const { invalidateTransactions } = useQueryInvalidation();

  const handleAddInstallmentTransactions = useCallback(async (transactionsData: InstallmentTransactionInput[]) => {
    if (!user) {return;}

    /**
     * Desfaz parcelas já criadas quando alguma etapa falha.
     * Usa a função atômica (que também reverte o saldo), nunca DELETE direto.
     */
    const rollbackCreated = async (ids: string[]) => {
      if (ids.length === 0) {return;}
      logger.warn(`[Installments] Revertendo ${ids.length} parcela(s) criadas antes da falha`);
      const results = await Promise.all(ids.map((id) =>
        supabase.rpc('atomic_delete_transaction', {
          p_user_id: user.id,
          p_transaction_id: id,
          p_scope: 'current',
        })
      ));
      const failed = results.filter((r) => r.error);
      if (failed.length > 0) {
        logger.error('[Installments] Falha ao reverter parcelas:', failed[0].error);
      }
    };

    let createdSoFar: string[] = [];
    try {
      const totalInstallments = transactionsData.length;

      const results = await Promise.all(
        transactionsData.map(async (data, index) => {
          const dateStr = toLocalDateString(data.date);
          logger.debug(`Criando parcela ${index + 1}/${totalInstallments}:`, {
            description: data.description,
            originalDate: data.date.toISOString(),
            dateStr,
            currentInstallment: data.currentInstallment
          });
          
          const { data: rpcData, error } = await supabase.rpc('atomic_create_transaction', {
            p_user_id: user.id,
            p_description: data.description,
            p_amount: data.amount / 100,
            p_date: dateStr,
            p_type: data.type,
            p_category_id: data.category_id,
            p_account_id: data.account_id,
            p_status: data.status,
            p_invoice_month: data.invoiceMonth ?? undefined,
            p_invoice_month_overridden: data.invoiceMonthOverridden ?? false,
          });

          if (error) {
            return { data: null, error };
          }

          const record = rpcData && Array.isArray(rpcData) ? rpcData[0] as { transaction_id?: string; success?: boolean; error_message?: string } : null;

          if (!record || record.success === false) {
            const err = new Error(record?.error_message || 'Erro ao criar lançamento parcelado');
            return { data: null, error: err };
          }

          return {
            data: {
              transaction: { id: record.transaction_id },
            },
            error: null,
          };
        })
      );

      createdSoFar = results
        .map((r) => (r.data?.transaction as { id?: string } | undefined)?.id)
        .filter((id): id is string => typeof id === 'string');

      const errors = results.filter((r) => r.error);
      if (errors.length > 0) {
        // Tudo ou nada: remove as parcelas que chegaram a ser criadas
        await rollbackCreated(createdSoFar);
        createdSoFar = [];
        const firstError = errors[0].error;
        const errorMessage = getErrorMessage(firstError);
        
        if (errorMessage.includes('Credit limit exceeded')) {
          const match = errorMessage.match(/Available: ([\d.-]+).*Limit: ([\d.]+).*Used: ([\d.]+).*Requested: ([\d.]+)/);
          
          let friendlyMessage = 'Limite do cartão de crédito excedido ao criar parcelas. ';
          if (match) {
            const available = (parseFloat(match[1]) / 100).toFixed(2);
            const limit = (parseFloat(match[2]) / 100).toFixed(2);
            const used = (parseFloat(match[3]) / 100).toFixed(2);
            const requested = (parseFloat(match[4]) / 100).toFixed(2);
            
            friendlyMessage += `Disponível: R$ ${available} | Limite: R$ ${limit} | Usado: R$ ${used} | Solicitado por parcela: R$ ${requested}`;
          } else {
            friendlyMessage += 'Reduza o número de parcelas, o valor ou aumente o limite do cartão.';
          }
          
          toast({
            title: 'Limite de crédito excedido',
            description: friendlyMessage,
            variant: 'destructive',
          });
          return;
        }
        throw firstError;
      }

      const createdIds = results
        .map((r) => {
          const transactionData = r.data as Record<string, unknown> | null;
          return transactionData?.transaction as { id?: string } | undefined;
        })
        .filter((t): t is { id: string } => t !== undefined && typeof t.id === 'string')
        .map(t => t.id);

      if (createdIds.length !== totalInstallments) {
        logger.error('Mismatch between installments created and expected', {
          expected: totalInstallments,
          created: createdIds.length,
        });
        throw new Error('Erro ao registrar metadados das parcelas');
      }

      const parentId = createdIds[0];

      const updatePromises = createdIds.map((id, index) => 
        // eslint-disable-next-line no-restricted-syntax -- só metadados de parcelas após criação atômica; não altera valor/status
        supabase
          .from('transactions')
          .update({
            installments: totalInstallments,
            current_installment: index + 1,
            parent_transaction_id: parentId,
          })
          .eq('id', id)
      );

      const updateResults = await Promise.all(updatePromises);
      const updateErrors = updateResults.filter(r => r.error);
      
      if (updateErrors.length > 0) {
        logger.error('Error updating installment metadata:', updateErrors[0].error);
        throw updateErrors[0].error;
      }

      createdSoFar = [];
      // ✅ Invalidação imediata dispara refetch automático sem delay
      await invalidateTransactions();
    } catch (error: unknown) {
      await rollbackCreated(createdSoFar);
      logger.error('Error adding installment transactions:', error);
      const errorMessage = getErrorMessage(error);
      toast({
        title: 'Erro ao criar parcelas',
        description: errorMessage,
        variant: 'destructive',
      });
      throw error;
    }
  }, [user, invalidateTransactions, toast]);

  return {
    handleAddInstallmentTransactions,
  };
}
