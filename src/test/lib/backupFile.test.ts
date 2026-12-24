import { describe, it, expect } from 'vitest';
import {
  BackupFileError,
  backupFileName,
  checkBackupFile,
  hasBackupData,
  parseBackup,
} from '@/lib/backup/backupFile';

const valid = {
  accounts: [{ id: 'a1', name: 'Corrente', type: 'checking', balance: 100 }],
  categories: [{ id: 'c1', name: 'Mercado', type: 'expense' }],
  transactions: [{ id: 't1', description: 'Feira', amount: -10, date: '2026-12-01', type: 'expense', account_id: 'a1' }],
  settings: { theme: 'dark' },
  profile: { role: 'admin' },
  backupVersion: '2.0',
};

describe('checkBackupFile', () => {
  it('exige .json e no máximo 10MB', () => {
    expect(() => checkBackupFile({ name: 'b.JSON', size: 10 })).not.toThrow();
    expect(() => checkBackupFile({ name: 'b.xlsx', size: 10 })).toThrow(BackupFileError);
    expect(() => checkBackupFile({ name: 'b.json', size: 10 * 1024 * 1024 + 1 })).toThrow('no máximo 10MB');
  });
});

describe('parseBackup', () => {
  it('backup válido: só os dados restauráveis (sem perfil) e o resumo', () => {
    const { backup, summary } = parseBackup(JSON.stringify(valid));
    expect(summary).toEqual({ accounts: 1, categories: 1, transactions: 1 });
    expect(Object.keys(backup).sort()).toEqual(['accounts', 'categories', 'settings', 'transactions']);
    expect(backup.settings).toEqual({ theme: 'dark' });
  });

  it('backup antigo sem configurações nem versão', () => {
    const { backup } = parseBackup(JSON.stringify({ accounts: valid.accounts }));
    expect(backup.transactions).toEqual([]);
    expect(backup.settings).toEqual({});
  });

  it.each([
    ['', 'Arquivo vazio'],
    ['{ruim', 'Arquivo JSON inválido'],
    ['[1,2]', 'Estrutura de dados inválida'],
    [JSON.stringify({ accounts: {} }), 'Formato de contas inválido'],
    [JSON.stringify({ transactions: 'x' }), 'Formato de lançamentos inválido'],
    [JSON.stringify({ accounts: [], categories: [], transactions: [] }), 'não tem contas, categorias nem lançamentos'],
    [JSON.stringify({ ...valid, transactions: [{ id: 't', description: 'Órfã', account_id: 'zz' }] }), 'o lançamento "Órfã" aponta para uma conta'],
  ])('recusa %#', (text, msg) => {
    expect(() => parseBackup(text)).toThrow(msg);
  });
});

describe('nome e conteúdo', () => {
  it('nome do arquivo com data e hora UTC', () => {
    expect(backupFileName(new Date('2026-12-22T17:03:05.123Z'))).toBe('planiflow-backup-2026-12-22-17-03-05-123Z.json');
    expect(backupFileName(new Date('2026-12-22T17:03:05.123Z'), 'antes-de-restaurar')).toBe('antes-de-restaurar-2026-12-22-17-03-05-123Z.json');
  });

  it('hasBackupData', () => {
    const empty = { accounts: [], transactions: [], categories: [], settings: {}, profile: null, notification_settings: [], push_subscriptions: [], backup_schedules: [] };
    expect(hasBackupData(empty)).toBe(false);
    expect(hasBackupData({ ...empty, settings: { theme: 'x' } })).toBe(true);
  });
});
