import { describe, it, expect, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/useQueryInvalidation', () => ({ useQueryInvalidation: () => ({ invalidateTransactions: vi.fn() }) }));

import { detectTransferPairs, isBillPaymentPair } from '@/hooks/transactions/useImportMutations';
import type { ImportTransactionData } from '@/types';

const tx = (o: Partial<ImportTransactionData>): ImportTransactionData => ({
  description: 'x', amount: 500, date: '2026-12-23', type: 'expense', account_id: 'bb', status: 'completed', category: 'Transferência', ...o,
} as ImportTransactionData);

describe('importação de planilha exportada: transferências e pagamento de fatura', () => {
  // Como sai do Excel exportado (toImportData): saída "transfer" com destino; entrada sem destino vira "income"
  const rows = [
    tx({ description: 'Pagamento Fatura C6', type: 'transfer', account_id: 'bb', to_account_id: 'c6' }),
    tx({ description: 'Pagamento Recebido de BB', type: 'income', account_id: 'c6' }),
    tx({ description: 'Transferência para BB', type: 'transfer', account_id: 'cart', to_account_id: 'bb', amount: 131.12 }),
    tx({ description: 'Transferência de Carteira', type: 'income', account_id: 'bb', amount: 131.12 }),
  ];

  it('a linha de entrada é casada com a de saída (não vira receita a mais)', () => {
    const { pairs, remaining } = detectTransferPairs(rows);
    expect(pairs).toHaveLength(2);
    expect(remaining).toHaveLength(0);
    expect(pairs[0].income.description).toBe('Pagamento Recebido de BB');
  });

  it('transferência para cartão concluída vira pagamento de fatura; entre contas segue transferência', () => {
    const credit = new Set(['c6']);
    const { pairs } = detectTransferPairs(rows);
    expect(pairs.map((p) => isBillPaymentPair(p, credit))).toEqual([true, false]);
    expect(isBillPaymentPair({ expense: { status: 'pending' }, income: { account_id: 'c6', status: 'pending' } }, credit)).toBe(false);
  });
});
