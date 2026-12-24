import { supabase } from '@/integrations/supabase/client';
import { logger } from '@/lib/logger';

/** O que some ao excluir uma conta (account_deletion_preview, migração 20261224100000). */
export interface AccountDeletionPreview {
  ownCount: number;
  linkedCount: number;
  linkedAccounts: string[];
}

/** Busca a prévia; sem conexão ou erro devolve null (o aviso genérico continua valendo). */
export async function fetchAccountDeletionPreview(accountId: string): Promise<AccountDeletionPreview | null> {
  try {
    const { data, error } = await supabase.rpc('account_deletion_preview', { p_account_id: accountId });
    if (error) {throw error;}
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {return null;}
    return { ownCount: row.own_count ?? 0, linkedCount: row.linked_count ?? 0, linkedAccounts: row.linked_accounts ?? [] };
  } catch (error) {
    logger.warn('Não foi possível obter a prévia da exclusão da conta:', error);
    return null;
  }
}

const plural = (n: number, um: string, varios: string) => (n === 1 ? `1 ${um}` : `${n.toLocaleString('pt-BR')} ${varios}`);

/** Frases do aviso de exclusão (o que acontece e o que não volta). */
export function describeAccountDeletion(preview: AccountDeletionPreview | null): string[] {
  if (!preview) {
    return [
      'Os lançamentos desta conta também serão excluídos, junto com o outro lado de transferências e pagamentos de fatura feitos com ela.',
      'Esta ação não pode ser desfeita.',
    ];
  }
  const lines: string[] = [];
  lines.push(preview.ownCount === 0
    ? 'Esta conta não tem lançamentos.'
    : `${plural(preview.ownCount, 'lançamento desta conta será excluído', 'lançamentos desta conta serão excluídos')}.`);
  if (preview.linkedCount > 0) {
    const onde = preview.linkedAccounts.length > 0 ? ` em ${preview.linkedAccounts.join(', ')}` : '';
    lines.push(`${plural(preview.linkedCount, 'lançamento ligado', 'lançamentos ligados')}${onde} (transferências ou pagamentos de fatura) também ${preview.linkedCount === 1 ? 'será excluído' : 'serão excluídos'}, e o saldo dessas contas será recalculado.`);
  }
  if (preview.ownCount > 0 || preview.linkedCount > 0) {lines.push('Esta ação não pode ser desfeita.');}
  return lines;
}
