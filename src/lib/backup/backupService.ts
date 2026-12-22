/**
 * Backup completo (Configurações): leitura dos dados e restauração.
 * Extraído de SettingsPage (auditoria, item 23).
 */
import { supabase } from '@/integrations/supabase/client';
import type { Json } from '@/integrations/supabase/types';
import { logger } from '@/lib/logger';
import { BACKUP_VERSION, backupFileName, type BackupData, type BackupSummary } from './backupFile';

const NOT_FOUND = 'PGRST116';

/** Todos os dados do usuário no formato do arquivo de backup. */
export async function collectBackupData(): Promise<BackupData> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {throw new Error('User not authenticated');}

  const [accounts, transactions, categories, settings, profile, notificationSettings, pushSubscriptions, backupSchedules] = await Promise.all([
    supabase
      .from('accounts')
      .select('id, name, type, balance, limit_amount, due_date, closing_date, color, ignored, user_id, created_at, updated_at')
      .eq('user_id', user.id),
    supabase
      .from('transactions')
      .select(`
        id, description, amount, date, type, status, category_id, account_id, to_account_id,
        installments, current_installment, parent_transaction_id, linked_transaction_id,
        is_recurring, is_fixed, is_provision, recurrence_type, recurrence_end_date, invoice_month,
        invoice_month_overridden, user_id, created_at, updated_at
      `)
      .eq('user_id', user.id),
    supabase.from('categories').select('id, name, type, color, user_id, created_at, updated_at').eq('user_id', user.id),
    supabase.from('user_settings').select('*').eq('user_id', user.id).single(),
    supabase.from('profiles').select('*').eq('id', user.id).single(),
    supabase.from('notification_settings').select('*').eq('user_id', user.id),
    supabase.from('push_subscriptions').select('*').eq('user_id', user.id),
    supabase.from('backup_schedules').select('*').eq('user_id', user.id),
  ]);

  if (accounts.error) {throw accounts.error;}
  if (transactions.error) {throw transactions.error;}
  if (categories.error) {throw categories.error;}
  if (settings.error && settings.error.code !== NOT_FOUND) {throw settings.error;}
  if (profile.error && profile.error.code !== NOT_FOUND) {throw profile.error;}
  // notificações, push e agendamentos são opcionais

  return {
    accounts: accounts.data || [],
    transactions: transactions.data || [],
    categories: categories.data || [],
    settings: (settings.data as Record<string, unknown> | null) || {},
    profile: (profile.data as Record<string, unknown> | null) || null,
    notification_settings: notificationSettings.data || [],
    push_subscriptions: pushSubscriptions.data || [],
    backup_schedules: backupSchedules.data || [],
    exportDate: new Date().toISOString(),
    backupVersion: BACKUP_VERSION,
  };
}

/** Baixa o backup como arquivo .json no navegador. Devolve o nome do arquivo. */
export function downloadBackupFile(data: BackupData, prefix?: string): string {
  const fileName = backupFileName(new Date(), prefix);
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 100);
  return fileName;
}

export interface RestoreResult extends BackupSummary {
  settings: boolean;
}

/**
 * Restaura no servidor, numa transação: se qualquer passo falhar, NADA muda
 * (antes o app apagava tudo e só depois tentava inserir, tabela por tabela).
 */
export async function restoreBackup(backup: Pick<BackupData, 'accounts' | 'categories' | 'transactions' | 'settings'>): Promise<RestoreResult> {
  const { data, error } = await supabase.rpc('restore_user_backup', { p_backup: backup as unknown as Json });
  if (error) {
    logger.error('Falha ao restaurar backup:', error);
    throw new Error(error.message || 'Não foi possível restaurar o backup');
  }
  return data as unknown as RestoreResult;
}
