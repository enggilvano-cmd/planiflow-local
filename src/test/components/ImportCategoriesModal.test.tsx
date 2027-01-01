import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as XLSX from 'xlsx';
import { ImportCategoriesModal } from '@/components/import/ImportCategoriesModal';

// jsdom não implementa a rolagem usada ao achar duplicatas
Element.prototype.scrollIntoView = vi.fn();

type Props = Parameters<typeof ImportCategoriesModal>[0];

async function importReplacing(onImport: Props['onImportCategories'], onOpenChange: Props['onOpenChange']): Promise<void> {
  const user = userEvent.setup();
  const categories = [{ id: 'cat-1', name: 'Mercado', type: 'expense', color: '#000000' }] as Props['categories'];
  render(<ImportCategoriesModal open onOpenChange={onOpenChange} categories={categories} onImportCategories={onImport} />);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
    { Nome: 'Mercado', Tipo: 'Ambos', Cor: '#ff0000' },
    { Nome: 'Lazer', Tipo: 'Despesa', Cor: '#00ff00' },
  ]), 'Categorias');
  const bytes = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  const file = new File([bytes], 'categorias.xlsx');
  Object.defineProperty(file, 'arrayBuffer', { value: () => Promise.resolve(bytes) });
  fireEvent.change(document.querySelector('input[type=file]') as HTMLInputElement, { target: { files: [file] } });
  await screen.findByText(/Prévia das Categorias/);
  await user.click(document.querySelector('[aria-haspopup=menu]') as HTMLElement);
  await user.click(await screen.findByText('Substituir (mantém lançamentos)'));
  expect(screen.getByText(/Os lançamentos continuam nesta categoria/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /^Importar 2 categoria/ }));
  await waitFor(() => expect(onImport).toHaveBeenCalled());
}

describe('ImportCategoriesModal: Substituir', () => {
  it('atualiza a categoria existente e cria só a nova', async () => {
    const onImport = vi.fn(async () => {});
    const onOpenChange = vi.fn((_open: boolean) => {});
    await importReplacing(onImport, onOpenChange);
    expect(onImport).toHaveBeenCalledWith(
      [{ name: 'Lazer', type: 'expense', color: '#00FF00' }],
      [{ id: 'cat-1', name: 'Mercado', type: 'both', color: '#FF0000' }],
    );
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('erro ao gravar: a janela continua aberta', async () => {
    const onOpenChange = vi.fn((_open: boolean) => {});
    await importReplacing(vi.fn(async () => { throw new Error('falhou'); }), onOpenChange);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
