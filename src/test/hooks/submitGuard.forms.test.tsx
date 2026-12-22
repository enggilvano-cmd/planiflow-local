/**
 * Regressão (item 11): clique duplo, modal que fechava antes da resposta e
 * apagava os dados num erro, botão preso, pagamento offline "com erro".
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { useSubmitGuard } from '@/hooks/useSubmitGuard';

const invoke = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({ supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) } } }));
vi.mock('@/hooks/useCategories', () => ({ useCategories: () => ({ categories: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Mercado', type: 'expense' }] }) }));
vi.mock('@/hooks/useQueryInvalidation', () => ({ useQueryInvalidation: () => ({ invalidateTransactions: vi.fn(async () => {}) }) }));
const toast = vi.fn();
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/lib/sentry', () => ({ trackUserAction: vi.fn(), setSentryContext: vi.fn() }));

const { useAddTransactionForm } = await import('@/hooks/useAddTransactionForm');

const deferred = <T = void,>() => { let resolve!: (v: T) => void; let reject!: (e: unknown) => void; const promise = new Promise<T>((r, j) => { resolve = r; reject = j; }); return { promise, resolve, reject }; };
const ev = { preventDefault: () => {} } as unknown as React.FormEvent;

describe('useSubmitGuard', () => {
  it('dois envios no mesmo instante: executa só um; libera ao final (inclusive em erro)', async () => {
    const { result } = renderHook(() => useSubmitGuard());
    const d = deferred();
    const fn = vi.fn(() => d.promise);
    let p1!: Promise<unknown>, p2!: Promise<unknown>;
    act(() => { p1 = result.current.run(fn); p2 = result.current.run(fn); });
    expect(fn).toHaveBeenCalledTimes(1);
    await act(async () => { d.resolve(); await Promise.all([p1, p2]); });

    const failing = vi.fn(async () => { throw new Error('x'); });
    await act(async () => { await expect(result.current.run(failing)).rejects.toThrow('x'); });
    await act(async () => { await result.current.run(fn); });
    expect(fn).toHaveBeenCalledTimes(2); // trava liberada depois do erro
  });
});

describe('useAddTransactionForm', () => {
  const accounts = [{ id: '22222222-2222-4222-8222-222222222222', name: 'Nubank', type: 'checking', balance: 100, color: '#000' }];
  const setup = (onAddTransaction: (d: unknown) => Promise<void>) => {
    const onClose = vi.fn();
    const hook = renderHook(() => useAddTransactionForm({
      open: true, accounts: accounts as never, onAddTransaction: onAddTransaction as never, onClose,
    }));
    act(() => {
      hook.result.current.setFormData((f) => ({ ...f, description: 'Café', amount: 1050, type: 'expense', category_id: '11111111-1111-4111-8111-111111111111', account_id: '22222222-2222-4222-8222-222222222222', status: 'completed' }));
    });
    return { ...hook, onClose };
  };
  beforeEach(() => { vi.clearAllMocks(); invoke.mockReset(); });

  it('clique duplo: um único lançamento; modal só fecha DEPOIS da resposta', async () => {
    const d = deferred();
    const onAdd = vi.fn(() => d.promise);
    const { result, onClose } = setup(onAdd);
    await act(async () => { void result.current.handleSubmit(ev); void result.current.handleSubmit(ev); });
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled(); // antes fechava antes de enviar
    expect(result.current.isSubmitting).toBe(true);
    await act(async () => { d.resolve(); });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('erro: modal continua aberto, dados preservados, e a nova tentativa usa a MESMA chave', async () => {
    const onAdd = vi.fn().mockRejectedValueOnce(new Error('Saldo insuficiente')).mockResolvedValueOnce(undefined);
    const { result, onClose } = setup(onAdd);
    await act(async () => { await result.current.handleSubmit(ev); });
    expect(onClose).not.toHaveBeenCalled();
    expect(result.current.formData.description).toBe('Café');
    expect(result.current.formData.amount).toBe(1050);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining('Saldo insuficiente') }));

    await act(async () => { await result.current.handleSubmit(ev); });
    expect(onClose).toHaveBeenCalledTimes(1);
    const [first, second] = onAdd.mock.calls.map((c) => (c[0] as { clientId: string }).clientId);
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).toBe(first);
  });

  it('transação fixa com erro do servidor: NÃO registra sucesso nem fecha (antes engolia o erro)', async () => {
    invoke.mockResolvedValue({ data: { success: false, error: 'Account not found' }, error: null });
    const { result, onClose } = setup(vi.fn());
    act(() => { result.current.setFormData((f) => ({ ...f, isFixed: true })); });
    await act(async () => { await result.current.handleSubmit(ev); });
    expect(onClose).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining('Account not found') }));
    expect(invoke.mock.calls[0][1].body.client_id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('AddCategoryModal', () => {
  it('erro de validação não deixa o botão preso; envio seguinte funciona', async () => {
    const { AddCategoryModal } = await import('@/components/categories/AddCategoryModal');
    const onAdd = vi.fn(async () => {});
    const onOpenChange = vi.fn();
    render(<AddCategoryModal open onOpenChange={onOpenChange} onAddCategory={onAdd} />);
    fireEvent.click(screen.getByRole('button', { name: /^Adicionar$/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Adicionar$/ })).not.toBeDisabled());
    expect(onAdd).not.toHaveBeenCalled();
    // Importa o modal com a biblioteca de UI inteira (~2 s isolado); com a suíte
    // em paralelo chegou a passar dos 5 s padrão. Limite maior evita falso negativo.
  }, 20_000);
});
