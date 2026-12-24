/**
 * Backup completo (Configurações): formato do arquivo, validação e nomes.
 * Regras PURAS (sem React, sem rede). Extraído de SettingsPage (auditoria, item 23).
 *
 * A restauração em si roda no servidor numa transação (restore_user_backup):
 * aqui só se confere o arquivo ANTES de enviar, para dar uma mensagem clara.
 */

export const BACKUP_VERSION = '2.0';
export const MAX_BACKUP_BYTES = 10 * 1024 * 1024;

export interface BackupData {
  accounts: Record<string, unknown>[];
  transactions: Record<string, unknown>[];
  categories: Record<string, unknown>[];
  settings: Record<string, unknown>;
  profile: Record<string, unknown> | null;
  notification_settings: Record<string, unknown>[];
  push_subscriptions: Record<string, unknown>[];
  backup_schedules: Record<string, unknown>[];
  exportDate: string;
  backupVersion: string;
}

export interface BackupSummary {
  accounts: number;
  categories: number;
  transactions: number;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);

const LIST_FIELDS: [keyof BackupData, string][] = [
  ['accounts', 'contas'],
  ['transactions', 'lançamentos'],
  ['categories', 'categorias'],
  ['notification_settings', 'notificações'],
  ['push_subscriptions', 'subscrições push'],
  ['backup_schedules', 'agendamentos'],
];

/** Problema no arquivo: mensagem pronta para o usuário. */
export class BackupFileError extends Error {}

/** Confere nome e tamanho antes de ler o arquivo. */
export function checkBackupFile(file: { name: string; size: number }): void {
  if (!file.name.toLowerCase().endsWith('.json')) {
    throw new BackupFileError('Por favor, selecione um arquivo JSON válido');
  }
  if (file.size > MAX_BACKUP_BYTES) {
    throw new BackupFileError('O arquivo deve ter no máximo 10MB');
  }
}

/**
 * Lê e valida o conteúdo do arquivo. Devolve o que será restaurado e um resumo.
 * Recusa: JSON inválido, listas com formato errado, nenhuma conta/categoria/
 * transação, ou transação apontando para conta que não está no backup (o
 * servidor também confere tudo isso e não altera nada se algo estiver errado).
 */
export function parseBackup(text: string): { backup: Pick<BackupData, 'accounts' | 'categories' | 'transactions' | 'settings'>; summary: BackupSummary } {
  if (!text || text.trim() === '') {throw new BackupFileError('Arquivo vazio');}

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new BackupFileError(`Arquivo JSON inválido: ${e instanceof Error ? e.message : 'formato inválido'}`);
  }
  if (!isPlainObject(data)) {throw new BackupFileError('Estrutura de dados inválida');}

  for (const [field, label] of LIST_FIELDS) {
    if (data[field] !== undefined && !Array.isArray(data[field])) {
      throw new BackupFileError(`Formato de ${label} inválido - deve ser uma lista`);
    }
  }

  const list = (k: string): Record<string, unknown>[] => (Array.isArray(data[k]) ? data[k] as Record<string, unknown>[] : []);
  const backup = {
    accounts: list('accounts'),
    categories: list('categories'),
    transactions: list('transactions'),
    settings: isPlainObject(data.settings) ? data.settings : {},
  };
  if (backup.accounts.length + backup.categories.length + backup.transactions.length === 0) {
    throw new BackupFileError('O backup não tem contas, categorias nem lançamentos');
  }

  const accountIds = new Set(backup.accounts.map((a) => a.id));
  const orphan = backup.transactions.find((t) => !accountIds.has(t.account_id));
  if (orphan) {
    throw new BackupFileError(`Backup inválido: o lançamento "${String(orphan.description ?? '')}" aponta para uma conta que não está no backup`);
  }

  return {
    backup,
    summary: { accounts: backup.accounts.length, categories: backup.categories.length, transactions: backup.transactions.length },
  };
}

/** planiflow-backup-AAAA-MM-DD-HH-MM-SS.json (hora UTC, como antes) */
export function backupFileName(now: Date = new Date(), prefix = 'planiflow-backup'): string {
  const [date, time] = now.toISOString().replace(/[:.]/g, '-').split('T');
  return `${prefix}-${date}-${time.split('.')[0]}.json`;
}

/** Algum dado para salvar? */
export function hasBackupData(d: Omit<BackupData, 'exportDate' | 'backupVersion'>): boolean {
  return d.accounts.length > 0 || d.transactions.length > 0 || d.categories.length > 0
    || Object.keys(d.settings).length > 0 || d.profile !== null
    || d.notification_settings.length > 0 || d.push_subscriptions.length > 0 || d.backup_schedules.length > 0;
}
