import { useCallback } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/useAuth';
import { useQueryInvalidation } from '@/hooks/useQueryInvalidation';
import { useAccounts } from '../queries/useAccounts';
import type { Account, Transaction } from '@/types';
import { logger } from '@/lib/logger';
import { queryKeys } from '@/lib/queryClient';
import { getErrorMessage } from '@/lib/errorUtils';
import { newClientId } from '@/lib/clientId';
import { edgeFunctionErrorMessage } from '@/lib/edgeFunctionErrors';

/** Novo saldo devolvido pelo pagamento: objeto (atual) ou lista (versão antiga da função). */
function newBalanceOf(value: unknown): number | undefined {
  const record = (Array.isArray(value) ? value[0] : value) as { new_balance?: unknown } | null | undefined;
  const n = record?.new_balance;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

export function useCreditPaymentMutations() {
  const { user } = useAuth();
  const { toast } = useToast();
  const { invalidateTransactions } = useQueryInvalidation();
  const { accounts } = useAccounts();

  const handleCreditPayment = useCallback(async ({
    creditCardAccountId,
    debitAccountId,
    amount,
    paymentDate,
    invoiceMonth,
    clientId,
  }: {
    creditCardAccountId: string;
    debitAccountId: string;
    amount: number;
    paymentDate: string;
    invoiceMonth?: string;
    /** Chave de idempotência (ver src/lib/clientId.ts) */
    clientId?: string;
  }): Promise<{ creditAccount: Account; bankAccount: Account }> => {
    if (!user) {throw new Error('Usuário não autenticado');}

    try {
      const creditAccount = accounts.find((acc) => acc.id === creditCardAccountId);
      const bankAccount = accounts.find((acc) => acc.id === debitAccountId);

      if (!creditAccount || !bankAccount) {
        throw new Error('Conta de crédito ou conta bancária não encontrada.');
      }

      const { data, error } = await supabase.functions.invoke('atomic-pay-bill', {
        body: {
          client_id: clientId ?? newClientId(),
          credit_account_id: creditCardAccountId,
          debit_account_id: debitAccountId,
          amount: Math.abs(amount),
          payment_date: paymentDate,
          invoice_month: invoiceMonth,
        }
      });

      if (error) {
        logger.error('Erro ao processar pagamento de fatura:', error);
        throw new Error(await edgeFunctionErrorMessage(error, 'Falha ao processar pagamento'));
      }

      logger.info('🔄 Refazendo fetch após pagamento...');
      // ✅ Invalidação imediata dispara refetch automático sem delay
      await invalidateTransactions();

      return {
        // ?? e não ||: saldo 0 (fatura quitada) é um valor válido
        creditAccount: { ...creditAccount, balance: newBalanceOf(data?.credit_balance) ?? creditAccount.balance },
        bankAccount: { ...bankAccount, balance: newBalanceOf(data?.debit_balance) ?? bankAccount.balance },
      };
    } catch (error: unknown) {
      logger.error('Error processing credit payment:', error);
      const errorMessage = getErrorMessage(error);
      toast({
        title: 'Erro no pagamento',
        description: errorMessage,
        variant: 'destructive',
      });
      throw error;
    }
  }, [user, accounts, invalidateTransactions, toast]);

  const handleReversePayment = useCallback(async (paymentsToReverse: Transaction[]) => {
    if (!user || !paymentsToReverse || paymentsToReverse.length === 0) {
      toast({ title: 'Nenhum pagamento para estornar', variant: 'destructive' });
      return;
    }

    toast({ title: 'Estornando pagamento...' });

    try {
      const results = await Promise.all(
        paymentsToReverse.map(payment => 
          supabase.functions.invoke('atomic-delete-transaction', {
            body: {
              transaction_id: payment.id,
              scope: 'current',
            }
          })
        )
      );

      const failed = results.find(r => r.error);
      if (failed?.error) {throw new Error(await edgeFunctionErrorMessage(failed.error, 'Falha ao estornar'));}

      logger.info('🔄 Refazendo fetch após estorno...');
      // ✅ Invalidação imediata dispara refetch automático sem delay
      await invalidateTransactions();

      toast({ title: 'Pagamento estornado com sucesso!' });
    } catch (error: unknown) {
      logger.error('Erro ao estornar pagamento:', error);
      const errorMessage = getErrorMessage(error);
      toast({
        title: 'Erro ao estornar',
        description: errorMessage,
        variant: 'destructive',
      });
    }
  }, [user, invalidateTransactions, toast]);

  return {
    handleCreditPayment,
    handleReversePayment,
  };
}
