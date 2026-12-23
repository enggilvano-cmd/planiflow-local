/**
 * Backup completo (Configurações): leitura dos dados e restauração.
 * Extraído de SettingsPage (auditoria, item 23).
 */
import { supabase } from '@/integrations/supabase/client';
import type { Json } from '@/integrations/supabase/types';
import { logger } from '@/lib/logger';
import { BACKUP_VERSION, backupFileName, type BackupData, type BackupSummary } from './backupFile';

const NOT_FOUND = 'PGRST116';

/**
 * O servidor devolve no MÁXIMO 1.000 linhas por consulta (PGRST_DB_MAX_ROWS),
 * sem erro. Antes o backup fazia uma consulta só: com 3.281 transações, o
 * arquivo saía com 1.000 — e restaurá-lo apagaria as demais. Pagina por id
 * (ordem estável) até a página vir incompleta.
 */
export const BACKUP_PAGE_SIZE = 1000;
const TRANSACTION_COLUMNS = `
  id, description, amount, date, type, status, category_id, account_id, to_account_id,
  installments, current_installment, parent_transaction_id, linked_transaction_id,
  is_recurring, is_fixed, is_provision, recurrence_type, recurrence_end_date, invoice_month,
  invoice_month_overridden, reconciled, bank_reference, user_id, created_at, updated_at
`;

async function fetchAllTransactions(userId: string): Promise<{ data: Record<string, unknown>[]; error: unknown }> {
  const all: Record<string, unknown>[] = [];
  for (let page = 0; ; page++) {
    const from = page * BACKUP_PAGE_SIZE;
    const { data, error } = await supabase
      .from('transactions')
      .select(TRANSACTION_COLUMNS)
      .eq('user_id', userId)
      .order('id', { ascending: true })
      .range(from, from + BACKUP_PAGE_SIZE - 1);
    if (error) {return { data: [], error };}
    const rows = (data ?? []) as unknown as Record<string, unknown>[];
    all.push(...rows);
    if (rows.length < BACKUP_PAGE_SIZE) {break;}
  }
  return { data: all, error: null };
}

/** Todos os dados do usuário no formato do arquivo de backup. */
export async function collectBackupData(): Promise<BackupData> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {throw new Error('User not authenticated');}

  const [accounts, transactions, categories, settings, profile, notificationSettings, pushSubscriptions, backupSchedules] = await Promise.all([
    supabase
      .from('accounts')
      .select('id, name, type, balance, credit_limit, limit_amount, due_date, closing_date, color, ignored, user_id, created_at, updated_at')
      .eq('user_id', user.id),
    fetchAllTransactions(user.id),
    supabase.from('categories').select('id, name, type, color, user_id, created_at, updated_at').eq('user_id', user.id),
    supabase.from('user_settings').select('*').eq('user_id', user.id).single(),
    // profiles.id é o id da linha; o do usuário é user_id (antes vinha sempre vazio)
    supabase.from('profiles').select('*').eq('user_id', user.id).single(),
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

/** Quantas transações o usuário tem hoje (para comparar com o backup antes de restaurar). */
export async function countCurrentTransactions(): Promise<number | null> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {return null;}
  const { count, error } = await supabase
    .from('transactions')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', user.id);
  if (error) {
    logger.warn('Não foi possível contar as transações atuais:', error);
    return null;
  }
  return count ?? null;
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
