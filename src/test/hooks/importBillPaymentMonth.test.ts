import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const { invoke, from } = vi.hoisted(() => ({ invoke: vi.fn(), from: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { functions: { invoke }, from } }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/useQueryInvalidation', () => ({ useQueryInvalidation: () => ({ invalidateTransactions: vi.fn() }) }));

import { useImportMutations } from '@/hooks/transactions/useImportMutations';
import type { ImportTransactionData } from '@/types';

const tx = (o: Partial<ImportTransactionData>): ImportTransactionData => ({
  description: 'Pagamento', amount: 500, date: '2026-12-10', type: 'transfer', account_id: 'bb', status: 'completed', category: 'Transferência', ...o,
} as ImportTransactionData);

async function importar(rows: ImportTransactionData[]): Promise<Record<string, unknown>> {
  const { result } = renderHook(() => useImportMutations());
  await act(async () => { await result.current.handleImportTransactions(rows); });
  const calls = invoke.mock.calls.filter(([fn]) => fn === 'atomic-pay-bill');
  expect(calls).toHaveLength(1);
  return calls[0][1].body;
}

describe('importação: mês da fatura do pagamento de cartão', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invoke.mockResolvedValue({ data: {}, error: null });
    from.mockImplementation((table: string) => {
      const data = table === 'accounts' ? [{ id: 'c6' }] : [{ id: 'cat', name: 'Transferência' }];
      const q = { select: () => q, eq: () => q, in: () => q, then: (ok: (v: unknown) => void) => ok({ data, error: null }) };
      return q;
    });
  });

  it('envia o mês que vem na linha de entrada do cartão (planilha exportada)', async () => {
    const body = await importar([
      tx({ to_account_id: 'c6' }),
      tx({ type: 'income', account_id: 'c6', invoice_month: '2026-11' }),
    ]);
    expect(body).toMatchObject({ credit_account_id: 'c6', debit_account_id: 'bb', invoice_month: '2026-11' });
  });

  it('usa o mês da linha de saída quando só ela existe', async () => {
    expect((await importar([tx({ to_account_id: 'c6', invoice_month: '2026-12' })])).invoice_month).toBe('2026-12');
  });

  it('sem mês na planilha, não envia nada (o servidor recusa texto vazio)', async () => {
    expect((await importar([tx({ to_account_id: 'c6' })])).invoice_month).toBeUndefined();
  });
});
