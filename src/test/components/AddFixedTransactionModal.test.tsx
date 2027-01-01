/** Novo lançamento fixo: só o dia do vencimento, começando no mês atual. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/useCategories', () => ({ useCategories: () => ({ categories: [] }) }));
// Select do Radix não abre no jsdom
vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: React.ReactNode }) => (
    <select value={value} onChange={(e) => onValueChange(e.target.value)}><option value="" />{children}</select>
  ),
  SelectTrigger: () => null, SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value }: { value: string }) => <option value={value}>{value}</option>,
}));
const { AddFixedTransactionModal } = await import('@/components/fixedtransactions/AddFixedTransactionModal');

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2027, 1, 10, 12)); });
afterEach(() => { vi.useRealTimers(); });

describe('AddFixedTransactionModal', () => {
  it('mostra só o dia (hoje por padrão) e envia a data do mês atual + o dia escolhido', async () => {
    const onAdd = vi.fn();
    render(<AddFixedTransactionModal open onOpenChange={() => {}} onAddTransaction={onAdd}
      accounts={[{ id: 'a1', name: 'Inter', type: 'checking', balance: 0, color: '#111' }]} />);
    expect(screen.getByText('Dia do vencimento')).toBeTruthy();
    expect(screen.queryByText('Data')).toBeNull();
    const [tipo, dia, , conta] = screen.getAllByRole('combobox') as HTMLSelectElement[];
    expect(dia.value).toBe('10');
    fireEvent.change(screen.getByLabelText('Descrição'), { target: { value: 'Aluguel' } });
    fireEvent.change(screen.getByLabelText('Valor'), { target: { value: '150000' } });
    fireEvent.change(tipo, { target: { value: 'expense' } });
    fireEvent.change(dia, { target: { value: '31' } });
    fireEvent.change(conta, { target: { value: 'a1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar' }));
    await waitFor(() => expect(onAdd).toHaveBeenCalled());
    expect(onAdd.mock.calls[0][0]).toMatchObject({ date: '2027-02-28', day_of_month: 31, amount: 1500 });
  });
});
