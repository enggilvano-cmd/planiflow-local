import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/useAuth';
import { useAccounts } from '../queries/useAccounts';
import { logger } from '@/lib/logger';
import { queryKeys } from '@/lib/queryClient';
import { getErrorMessage } from '@/lib/errorUtils';
import { toLocalDateString } from '@/lib/dateUtils';
import { newClientId, isMissingRpc } from '@/lib/clientId';

export function useTransferMutations() {
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { accounts } = useAccounts();

  const handleTransfer = useCallback(async (
    fromAccountId: string,
    toAccountId: string,
    amount: number,
    date: Date,
    clientId: string = newClientId()
  ) => {
    if (!user) {throw new Error('Usuário não autenticado');}

    try {
      const fromAccount = accounts.find((acc) => acc.id === fromAccountId);
      const toAccount = accounts.find((acc) => acc.id === toAccountId);
      if (!fromAccount || !toAccount) {throw new Error('Contas não encontradas');}

      const transferArgs = {
        p_user_id: user.id,
        p_from_account_id: fromAccountId,
        p_to_account_id: toAccountId,
        p_amount: amount,
        p_date: toLocalDateString(date),
        p_outgoing_description: `Transferência para ${toAccount.name}`,
        p_incoming_description: `Transferência de ${fromAccount.name}`,
        p_status: 'completed',
      };

      // Chamada direta RPC (versão idempotente; cai para a antiga se a migração não foi aplicada)
      let { data, error } = await supabase.rpc('atomic_create_transfer_idem', { ...transferArgs, p_client_id: clientId });
      if (isMissingRpc(error)) {
        logger.warn('atomic_create_transfer_idem indisponível no servidor; usando versão não idempotente');
        ({ data, error } = await supabase.rpc('atomic_create_transfer', transferArgs));
      }

      if (error) {throw error;}

      // Verificar sucesso retornado pela função SQL
      // A função retorna uma tabela, então data é um array
      const result = Array.isArray(data) ? data[0] : data;
      
      if (result && result.success === false) {
        throw new Error(result.error_message || 'Erro desconhecido ao processar transferência');
      }

      // ✅ Invalidação imediata dispara refetch automático sem delay
      void queryClient.invalidateQueries({ queryKey: queryKeys.transactionsBase });
      void queryClient.invalidateQueries({ queryKey: queryKeys.accounts });

      // Retornar as contas envolvidas na transferência
      return { fromAccount, toAccount };
    } catch (error: unknown) {
      logger.error('Error processing transfer:', error);
      const errorMessage = getErrorMessage(error);
      toast({
        title: 'Erro na transferência',
        description: errorMessage,
        variant: 'destructive',
      });
      throw error;
    }
  }, [user, accounts, queryClient, toast]);

  // Exclusão e edição de transferências seguem pelo fluxo normal de lançamentos
  // (atomic_delete_transaction / atomic-edit-transaction), que mantêm os dois
  // lados e o saldo consistentes. As antigas handleDeleteTransfer/handleEditTransfer
  // usavam a coluna inexistente transfer_id e a função inexistente atomic_update_transfer.

  return {
    handleTransfer,
  };
}
