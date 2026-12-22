/**
 * Regressão (item 11): pagamento de fatura offline lançava erro DEPOIS de
 * enfileirar — o usuário via "registrado" + "Erro", o modal ficava aberto e uma
 * nova tentativa enfileirava o pagamento de novo (pagamento em dobro).
 */
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const enqueue = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@/lib/offlineQueue', () => ({ offlineQueue: { enqueue: (...a: unknown[]) => enqueue(...a) } }));
vi.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => false }));
vi.mock('./useCreditPaymentMutations', () => ({ useCreditPaymentMutations: () => ({ handleCreditPayment: vi.fn() }) }));
vi.mock('@/hooks/transactions/useCreditPaymentMutations', () => ({ useCreditPaymentMutations: () => ({ handleCreditPayment: vi.fn() }) }));
const toast = vi.fn();
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));

const { useOfflineCreditPaymentMutations } = await import('@/hooks/transactions/useOfflineCreditPaymentMutations');
const { queryKeys } = await import('@/lib/queryClient');

describe('useOfflineCreditPaymentMutations (offline)', () => {
  it('enfileira UMA vez e resolve com as contas do cache, sem aviso de erro', async () => {
    const qc = new QueryClient();
    qc.setQueryData(queryKeys.accounts, [{ id: 'cc', name: 'Cartão' }, { id: 'bank', name: 'Nubank' }]);
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useOfflineCreditPaymentMutations(), { wrapper });

    let res: { creditAccount: { name?: string }; bankAccount: { name?: string } } | undefined;
    await act(async () => {
      res = await result.current.handleCreditPayment({
        creditCardAccountId: 'cc', debitAccountId: 'bank', amount: 300, paymentDate: '2026-12-22',
      });
    });

    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(res?.creditAccount.name).toBe('Cartão');
    expect(res?.bankAccount.name).toBe('Nubank');
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Pagamento registrado' }));
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
  });
});
