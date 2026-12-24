import { useEffect } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { safeStorage } from '@/lib/safeStorage';
import { noticeKey, subscriptionNotice } from '@/lib/subscriptionNotice';

const NOTIFICATION_KEY = 'last_expiration_notice';

/**
 * Aviso na tela do fim do teste grátis / da assinatura, uma vez por faixa
 * (30, 7 e 3 dias, amanhã, hoje, vencida). Antes só aparecia em dias exatos
 * e usava a data do teste grátis antes da assinatura.
 */
export function useExpirationNotifications() {
  const { profile } = useAuth();
  const { toast } = useToast();

  useEffect(() => {
    const notice = subscriptionNotice(profile);
    if (!notice) {return;}

    const key = noticeKey(notice);
    if (safeStorage.getItem(NOTIFICATION_KEY) === key) {return;}

    toast({
      title: notice.title,
      description: notice.message,
      variant: notice.band === 'expired' ? 'destructive' : 'default',
      duration: 10000,
    });
    safeStorage.setItem(NOTIFICATION_KEY, key);
  }, [profile, toast]);
}
