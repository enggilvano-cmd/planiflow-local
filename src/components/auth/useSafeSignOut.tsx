import { useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import type { SignOutResult } from '@/hooks/useOfflineAuth';

type SignOutFn = (options?: { discardPending?: boolean }) => Promise<SignOutResult>;

/**
 * "Sair" que não perde alterações feitas offline. Se o logout voltar bloqueado
 * (há operações não enviadas), mostra a confirmação; só "Sair e descartar"
 * apaga. O diálogo fica FORA do menu suspenso (que desmonta ao fechar).
 */
export function useSafeSignOut(signOut: SignOutFn) {
  const [pendingCount, setPendingCount] = useState<number | null>(null);

  const requestSignOut = async () => {
    const result = await signOut();
    if (result.blocked) {setPendingCount(result.pendingCount ?? 1);}
  };

  const signOutDialog = (
    <AlertDialog open={pendingCount !== null} onOpenChange={(open) => { if (!open) {setPendingCount(null);} }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Alterações ainda não sincronizadas</AlertDialogTitle>
          <AlertDialogDescription>
            {pendingCount === 1
              ? 'Há 1 alteração feita sem conexão que ainda não foi enviada ao servidor.'
              : `Há ${pendingCount ?? 0} alterações feitas sem conexão que ainda não foram enviadas ao servidor.`}{' '}
            Se sair agora, elas serão perdidas. Conecte-se à internet e aguarde a sincronização para não perder nada.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Continuar no app</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            onClick={() => {
              setPendingCount(null);
              void signOut({ discardPending: true });
            }}
          >
            Sair e descartar
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  return { requestSignOut, signOutDialog };
}
