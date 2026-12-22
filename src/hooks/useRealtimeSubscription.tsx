import { useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useQueryInvalidation } from '@/hooks/useQueryInvalidation';
import { logger } from '@/lib/logger';
import { createRealtimeCoalescer, type RealtimeTable } from '@/lib/realtimeCoalescer';

export function useRealtimeSubscription() {
  const { invalidateTransactions, invalidateCategories } = useQueryInvalidation();
  const { user } = useAuth();

  useEffect(() => {
    if (!user) {return;}

    logger.info('Setting up realtime subscriptions for user:', user.id);

    // Eventos são agrupados: uma rajada (ex.: editar série fixa de 24 meses)
    // vira UMA recarga do que está em tela. Antes: 2 recargas por evento
    // (imediata + "retry de segurança" de 500 ms), dezenas por operação em lote.
    const coalescer = createRealtimeCoalescer((tables) => {
      logger.info('Realtime: aplicando mudanças agrupadas', [...tables]);
      // invalidateTransactions já inclui as contas (saldos); categorias e contas
      // também mudam nomes/cores exibidos junto das transações.
      void invalidateTransactions();
      if (tables.has('categories')) {
        void invalidateCategories();
      }
    });

    const onChange = (table: RealtimeTable) => () => coalescer.push(table);
    // INSERT/UPDATE filtrados por usuário no próprio canal (o servidor nem
    // envia eventos de outras contas). DELETE NÃO aceita filtro no Supabase
    // Realtime (a linha apagada só traz a chave): com filtro, exclusões feitas
    // em outro aparelho deixariam de atualizar a tela — então fica sem filtro.
    const filter = `user_id=eq.${user.id}`;
    const tables: RealtimeTable[] = ['transactions', 'accounts', 'categories'];

    let channel = supabase.channel('db-changes');
    for (const table of tables) {
      channel = channel
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table, filter }, onChange(table))
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table, filter }, onChange(table))
        .on('postgres_changes', { event: 'DELETE', schema: 'public', table }, onChange(table));
    }
    channel
      // (lançamentos fixos ficam na própria tabela transactions — não existe
      // tabela fixed_transactions; escutá-la podia derrubar o canal inteiro)
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          logger.info('Successfully subscribed to realtime changes');
        } else if (status === 'CHANNEL_ERROR') {
          logger.error('Failed to subscribe to realtime changes');
        }
      });

    return () => {
      logger.info('Cleaning up realtime subscriptions');
      coalescer.cancel();
      void supabase.removeChannel(channel);
      logger.info('Realtime subscription cleanup complete');
    };
  }, [user, invalidateTransactions, invalidateCategories]);
}
