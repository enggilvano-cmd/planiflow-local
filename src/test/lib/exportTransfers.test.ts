import { describe, it, expect, vi } from 'vitest';

const sheets: Array<Record<string, unknown>[]> = [];
vi.mock('@/lib/lazyImports', () => ({
  loadXLSX: async () => ({
    utils: {
      json_to_sheet: (rows: Record<string, unknown>[]) => { sheets.push(rows); return {}; },
      book_new: () => ({}),
      book_append_sheet: () => undefined,
    },
    writeFile: () => undefined,
  }),
}));

import { exportTransactionsToExcel } from '@/lib/exportUtils';

const accounts = [
  { id: 'bb', name: 'Banco do Brasil', type: 'checking', balance: 0 },
  { id: 'c6', name: 'C6 Master M', type: 'credit', balance: 0 },
  { id: 'cart', name: 'Carteira', type: 'checking', balance: 0 },
] as never;
const categories = [{ id: 'lazer', name: 'Lazer', type: 'expense' }] as never;
const base = { date: '2026-12-23', status: 'completed' as const };

describe('Excel de transações: transferências e pagamento de fatura', () => {
  it('pagamento de fatura sai como transferência, igual à transferência entre contas', async () => {
    sheets.length = 0;
    await exportTransactionsToExcel([
      { ...base, id: 'p1', description: 'Pagamento Fatura C6 Master M', amount: -500, type: 'expense', account_id: 'bb', linked_transaction_id: 'p2' },
      { ...base, id: 'p2', description: 'Pagamento Recebido de Banco do Brasil', amount: 500, type: 'income', account_id: 'c6', linked_transaction_id: 'p1' },
      { ...base, id: 't1', description: 'Transferência para Banco do Brasil', amount: -131.12, type: 'transfer', account_id: 'cart', to_account_id: 'bb' },
      { ...base, id: 't2', description: 'Transferência de Carteira', amount: 131.12, type: 'transfer', account_id: 'bb', linked_transaction_id: 't1' },
      { ...base, id: 'x1', description: 'BURGUER', amount: -50, type: 'expense', account_id: 'c6', category_id: 'lazer' },
    ], accounts, categories);
    const rows = sheets[0];
    const pick = (r: Record<string, unknown>) => [r['Categoria'], r['Tipo'], r['Conta'], r['Conta Destino']];
    expect(rows.map(pick)).toEqual([
      ['Transferência', 'Transferência', 'Banco do Brasil', 'C6 Master M'],
      ['Transferência', 'Transferência', 'C6 Master M', ''],
      ['Transferência', 'Transferência', 'Carteira', 'Banco do Brasil'],
      ['Transferência', 'Transferência', 'Banco do Brasil', ''],
      ['Lazer', 'Despesa', 'C6 Master M', ''],
    ]);
  });
});
