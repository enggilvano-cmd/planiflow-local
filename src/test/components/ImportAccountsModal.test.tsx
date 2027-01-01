import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import * as XLSX from 'xlsx';
import { ImportAccountsModal } from '@/components/import/ImportAccountsModal';
import { exportAccountsToExcel } from '@/lib/exportUtils';

const written = vi.hoisted(() => ({ workbook: null as unknown }));
vi.mock('@/lib/lazyImports', async (original) => {
  const xlsx = await vi.importActual<typeof import('xlsx')>('xlsx');
  return {
    ...(await original<object>()),
    loadXLSX: () => Promise.resolve({ ...xlsx, writeFile: (wb: unknown) => { written.workbook = wb; } }),
  };
});

const row = (extra: Record<string, unknown>): Record<string, unknown> => ({ Nome: 'Conta A', Tipo: 'Conta Corrente', Cor: '#3b82f6', ...extra });

function sheetBook(rows: Record<string, unknown>[]): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Contas');
  return wb;
}

async function openWith(workbook: XLSX.WorkBook): Promise<ReturnType<typeof vi.fn>> {
  const onImport = vi.fn().mockResolvedValue(undefined);
  render(<ImportAccountsModal open onOpenChange={vi.fn()} accounts={[]} onImportAccounts={onImport} />);
  const bytes = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  const file = new File([bytes], 'contas.xlsx');
  Object.defineProperty(file, 'arrayBuffer', { value: () => Promise.resolve(bytes) });
  fireEvent.change(document.querySelector('input[type=file]') as HTMLInputElement, { target: { files: [file] } });
  await screen.findByText(/Prévia das Contas/);
  return onImport;
}

async function importAll(onImport: ReturnType<typeof vi.fn>): Promise<Record<string, unknown>[]> {
  fireEvent.click(screen.getByRole('button', { name: /^Importar \d+ conta/ }));
  await waitFor(() => expect(onImport).toHaveBeenCalled());
  return onImport.mock.calls[0][0] as Record<string, unknown>[];
}

describe('ImportAccountsModal: saldo e limite em reais', () => {
  beforeEach(() => { written.workbook = null; });

  it.each([
    ['número', 5000, 1500.5],
    ['texto brasileiro', '5.000,00', '1.500,50'],
    ['texto com ponto decimal', '5000.00', '1500.50'],
  ])('%s: mostra e envia o valor da planilha', async (_nome, saldo, limite) => {
    const onImport = await openWith(sheetBook([row({ Saldo: saldo, Limite: limite })]));
    expect(screen.getByText(/^R\$\s5\.000,00$/)).toBeInTheDocument();
    expect(screen.getByText(/^R\$\s1\.500,50$/)).toBeInTheDocument();
    const [conta] = await importAll(onImport);
    expect(conta).toMatchObject({ balance: 5000, credit_limit: 1500.5 });
  });

  it('exportar e importar de volta não muda os valores', async () => {
    await exportAccountsToExcel([
      { name: 'Cartão', type: 'credit', balance: -1234.56, credit_limit: 15000, closing_date: 25, due_date: 5, color: '#ef4444' },
      { name: 'Corrente', type: 'checking', balance: 1234567.89, color: '#3b82f6' },
    ] as Parameters<typeof exportAccountsToExcel>[0]);
    const contas = await importAll(await openWith(written.workbook as XLSX.WorkBook));
    expect(contas).toHaveLength(2);
    expect(contas[0]).toMatchObject({ balance: -1234.56, credit_limit: 15000, closing_date: 25, due_date: 5 });
    expect(contas[1]).toMatchObject({ balance: 1234567.89 });
  });

  it('saldo que não é número aparece como erro, em vez de entrar como zero', async () => {
    await openWith(sheetBook([row({ Saldo: 'mil reais' })]));
    expect(screen.getByText(/Saldo inválido/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Importar 0 conta/ })).toBeDisabled();
  });
});
