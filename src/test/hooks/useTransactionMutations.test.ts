import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode } from 'react';
import { useTransactionMutations } from '@/hooks/transactions/useTransactionMutations';
import { supabase } from '@/integrations/supabase/client';
import type { TransactionInput } from '@/types';

// Respostas simuladas não precisam seguir o tipo exato do PostgREST
const rpcMock = (): Mock => supabase.rpc as unknown as Mock;

// Mock dependencies
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    functions: {
      invoke: vi.fn(),
    },
    rpc: vi.fn(() => Promise.resolve({ data: null, error: null })),
    from: vi.fn(() => {
      const builder: any = {
        delete: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        then: (resolve: any) => resolve({ error: null, count: 1 }),
      };
      return builder;
    }),
    auth: {
      getUser: vi.fn(),
    },
  },
}));

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'test-user-id' } }),
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({
    toast: vi.fn(),
  }),
}));

describe('useTransactionMutations', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    vi.clearAllMocks();
  });

  const wrapper = ({ children }: { children: ReactNode }) => {
    return QueryClientProvider({ client: queryClient, children });
  };

  describe('handleAddTransaction', () => {
    it('should successfully add a transaction', async () => {
      const mockInvoke = vi.mocked(supabase.functions.invoke);
      mockInvoke.mockResolvedValueOnce({ data: { success: true }, error: null });

      const { result } = renderHook(() => useTransactionMutations(), { wrapper });

      const transactionData: TransactionInput = {
        description: 'Test Transaction',
        amount: 10000,
        date: new Date(2025, 0, 1), // data local, como o seletor de data envia
        type: 'expense',
        category_id: 'cat-123',
        account_id: 'acc-123',
        status: 'completed',
      };

      await result.current.handleAddTransaction(transactionData);

      expect(mockInvoke).toHaveBeenCalledWith('atomic-transaction', {
        body: {
          transaction: {
            description: 'Test Transaction',
            amount: 10000,
            date: '2025-01-01',
            type: 'expense',
            category_id: 'cat-123',
            account_id: 'acc-123',
            status: 'completed',
            invoice_month: null,
            invoice_month_overridden: false,
          },
        },
      });
    });

    it('should handle credit limit exceeded error', async () => {
      const mockInvoke = vi.mocked(supabase.functions.invoke);
      mockInvoke.mockResolvedValueOnce({
        data: null,
        error: {
          message: 'Credit limit exceeded. Available: 50000 | Limit: 100000 | Used: 50000 | Requested: 60000',
        },
      });

      const { result } = renderHook(() => useTransactionMutations(), { wrapper });

      const transactionData: TransactionInput = {
        description: 'Test Transaction',
        amount: 60000,
        date: new Date(2025, 0, 1), // data local, como o seletor de data envia
        type: 'expense',
        category_id: 'cat-123',
        account_id: 'credit-acc-123',
        status: 'completed',
      };

      await expect(result.current.handleAddTransaction(transactionData)).rejects.toThrow();

      expect(mockInvoke).toHaveBeenCalled();
    });

    it('should include invoice month for credit card transactions', async () => {
      const mockInvoke = vi.mocked(supabase.functions.invoke);
      mockInvoke.mockResolvedValueOnce({ data: { success: true }, error: null });

      const { result } = renderHook(() => useTransactionMutations(), { wrapper });

      const transactionData: TransactionInput = {
        description: 'Credit Card Purchase',
        amount: 10000,
        date: new Date(2025, 0, 1), // data local, como o seletor de data envia
        type: 'expense',
        category_id: 'cat-123',
        account_id: 'credit-acc-123',
        status: 'completed',
        invoiceMonth: '2025-02',
      };

      await result.current.handleAddTransaction(transactionData);

      expect(mockInvoke).toHaveBeenCalledWith('atomic-transaction', {
        body: expect.objectContaining({
          transaction: expect.objectContaining({
            invoice_month: '2025-02',
            invoice_month_overridden: true,
          }),
        }),
      });
    });
  });

  describe('handleEditTransaction', () => {
    it('should successfully edit a transaction', async () => {
      const mockInvoke = vi.mocked(supabase.functions.invoke);
      mockInvoke.mockResolvedValueOnce({ data: { success: true }, error: null });

      const { result } = renderHook(() => useTransactionMutations(), { wrapper });

      await result.current.handleEditTransaction(
        {
          id: 'tx-123',
          description: 'Updated Description',
          amount: 15000,
        },
        'current'
      );

      expect(mockInvoke).toHaveBeenCalledWith('atomic-edit-transaction', {
        body: {
          transaction_id: 'tx-123',
          updates: {
            description: 'Updated Description',
            amount: 15000,
          },
          scope: 'current',
        },
      });
    });

    it('should handle date conversion for edit', async () => {
      const mockInvoke = vi.mocked(supabase.functions.invoke);
      mockInvoke.mockResolvedValueOnce({ data: { success: true }, error: null });

      const { result } = renderHook(() => useTransactionMutations(), { wrapper });

      await result.current.handleEditTransaction(
        {
          id: 'tx-123',
          date: new Date(2025, 1, 15), // data local
        },
        'current'
      );

      expect(mockInvoke).toHaveBeenCalledWith('atomic-edit-transaction', {
        body: expect.objectContaining({
          updates: expect.objectContaining({
            date: '2025-02-15',
          }),
        }),
      });
    });

    it('should support different edit scopes', async () => {
      const mockInvoke = vi.mocked(supabase.functions.invoke);
      mockInvoke.mockResolvedValueOnce({ data: { success: true }, error: null });

      const { result } = renderHook(() => useTransactionMutations(), { wrapper });

      await result.current.handleEditTransaction(
        {
          id: 'tx-123',
          amount: 20000,
        },
        'all'
      );

      expect(mockInvoke).toHaveBeenCalledWith('atomic-edit-transaction', {
        body: expect.objectContaining({
          scope: 'all',
        }),
      });
    });
  });

  describe('handleDeleteTransaction', () => {
    it('should successfully delete a transaction', async () => {
      const mockRpc = rpcMock();
      mockRpc.mockResolvedValueOnce({ data: { success: true }, error: null });

      const { result } = renderHook(() => useTransactionMutations(), { wrapper });

      await result.current.handleDeleteTransaction('tx-123', 'current');

      expect(mockRpc).toHaveBeenCalledWith('atomic_delete_transaction', {
        p_user_id: 'test-user-id',
        p_transaction_id: 'tx-123',
        p_scope: 'current',
      });
    });

    it('should handle deletion of multiple transactions', async () => {
      const mockRpc = rpcMock();
      mockRpc.mockResolvedValueOnce({
        data: { success: true, deleted: 5 },
        error: null,
      });

      const { result } = renderHook(() => useTransactionMutations(), { wrapper });

      await result.current.handleDeleteTransaction('tx-123', 'all');

      await waitFor(() => {
        expect(mockRpc).toHaveBeenCalledWith('atomic_delete_transaction', {
          p_user_id: 'test-user-id',
          p_transaction_id: 'tx-123',
          p_scope: 'all',
        });
      });
    });

    it('should handle transaction not found error', async () => {
      const mockRpc = rpcMock();
      mockRpc.mockResolvedValueOnce({
        data: null,
        error: {
          message: 'Transaction not found',
          code: 'P0001',
          details: '',
          hint: '',
        },
      });

      const { result } = renderHook(() => useTransactionMutations(), { wrapper });

      await expect(
        result.current.handleDeleteTransaction('invalid-tx', 'current')
      ).rejects.toThrow();
    });
  });
});
