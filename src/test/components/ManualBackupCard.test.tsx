/**
 * Restauração de backup pela tela: valida o arquivo, pede confirmação, baixa
 * um backup de segurança ANTES e só então restaura (no servidor, atômico).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const toast = vi.fn();
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));

const order: string[] = [];
const collectBackupData = vi.fn(async () => {
  order.push('collect');
  return {
    accounts: [{ id: 'atual' }], transactions: [], categories: [], settings: {}, profile: null,
    notification_settings: [], push_subscriptions: [], backup_schedules: [], exportDate: '', backupVersion: '2.0',
  };
});
const downloadBackupFile = vi.fn((_data: unknown, prefix?: string) => { order.push(`download:${prefix ?? 'backup'}`); return 'arquivo.json'; });
const restoreBackup = vi.fn(async (_b: unknown) => { order.push('restore'); return { accounts: 1, categories: 1, transactions: 2, settings: false }; });
const countCurrentTransactions = vi.fn(async (): Promise<number | null> => 2);
vi.mock('@/lib/backup/backupService', () => ({
  countCurrentTransactions: () => countCurrentTransactions(),
  collectBackupData: () => collectBackupData(),
  downloadBackupFile: (d: unknown, p?: string) => downloadBackupFile(d, p),
  restoreBackup: (b: unknown) => restoreBackup(b),
}));

const { ManualBackupCard } = await import('@/components/settings/ManualBackupCard');

const backupJson = JSON.stringify({
  accounts: [{ id: 'a1', name: 'Corrente', type: 'checking' }],
  categories: [{ id: 'c1', name: 'Mercado', type: 'expense' }],
  transactions: [
    { id: 't1', description: 'Feira', account_id: 'a1' },
    { id: 't2', description: 'Pão', account_id: 'a1' },
  ],
});

const pickFile = (content: string, name = 'meu-backup.json') => {
  const input = screen.getByLabelText('Selecionar arquivo de backup para importar') as HTMLInputElement;
  const file = new File([content], name, { type: 'application/json' });
  fireEvent.change(input, { target: { files: [file] } });
};

describe('ManualBackupCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    order.length = 0;
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload: vi.fn() } as Location);
  });

  it('arquivo inválido: avisa e não restaura', async () => {
    render(<ManualBackupCard />);
    pickFile('{"accounts":[],"categories":[],"transactions":[]}');
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Arquivo de backup inválido',
      description: 'O backup não tem contas, categorias nem lançamentos',
    })));
    expect(screen.queryByText('Restaurar backup?')).toBeNull();
    expect(restoreBackup).not.toHaveBeenCalled();
  });

  it('pede confirmação com o resumo; cancelar não faz nada', async () => {
    render(<ManualBackupCard />);
    pickFile(backupJson);
    expect(await screen.findByText('Restaurar backup?')).toBeTruthy();
    expect(screen.getByText(/1 contas, 1 categorias e 2 lançamentos/)).toBeTruthy();
    expect(screen.getByText('meu-backup.json')).toBeTruthy();
    fireEvent.click(screen.getByText('Cancelar'));
    await waitFor(() => expect(screen.queryByText('Restaurar backup?')).toBeNull());
    expect(collectBackupData).not.toHaveBeenCalled();
    expect(restoreBackup).not.toHaveBeenCalled();
  });

  it('confirmar: backup de segurança ANTES de restaurar', async () => {
    render(<ManualBackupCard />);
    pickFile(backupJson);
    fireEvent.click(await screen.findByText('Substituir meus dados'));
    await waitFor(() => expect(restoreBackup).toHaveBeenCalled());
    expect(order).toEqual(['collect', 'download:planiflow-antes-de-restaurar', 'restore']);
    const sent = restoreBackup.mock.calls[0][0] as { transactions: unknown[] };
    expect(sent.transactions).toHaveLength(2);
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Backup restaurado' })));
  });

  it('mostra quantas transações existem hoje', async () => {
    render(<ManualBackupCard />);
    pickFile(backupJson);
    expect(await screen.findByText(/Hoje você tem/)).toBeTruthy();
    expect(screen.queryByText(/provavelmente está incompleto/)).toBeNull();
  });

  it('backup antigo cortado em 1.000: avisa que está incompleto', async () => {
    countCurrentTransactions.mockResolvedValueOnce(3281);
    const mil = JSON.stringify({
      accounts: [{ id: 'a1', name: 'C', type: 'checking' }],
      transactions: Array.from({ length: 1000 }, (_, i) => ({ id: 't' + i, description: 'x', account_id: 'a1' })),
    });
    render(<ManualBackupCard />);
    pickFile(mil);
    expect(await screen.findByText(/provavelmente está incompleto/)).toBeTruthy();
  });

  it('falha na restauração: avisa que nada foi alterado', async () => {
    restoreBackup.mockRejectedValueOnce(new Error('Backup inválido: tipo errado'));
    render(<ManualBackupCard />);
    pickFile(backupJson);
    fireEvent.click(await screen.findByText('Substituir meus dados'));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Erro na restauração',
      description: 'Backup inválido: tipo errado. Nenhum dado foi alterado.',
    })));
  });
});
