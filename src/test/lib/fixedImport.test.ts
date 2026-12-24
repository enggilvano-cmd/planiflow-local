import { describe, it, expect } from 'vitest';
import {
  buildTemplateRows,
  extractValue,
  firstOccurrenceDate,
  parseAmount,
  parseTransactionType,
  selectToCreate,
  selectToReplaceIds,
  summarize,
  validateFixedRow,
  type FixedImportContext,
  type ImportedFixedTransaction,
} from '@/lib/import/fixedImport';

const ctx: FixedImportContext = {
  accounts: [{ id: 'acc-1', name: 'Conta Corrente' }, { id: 'acc-2', name: 'Poupança' }],
  categories: [{ id: 'cat-1', name: 'Habitação' }, { id: 'cat-2', name: 'Serviços' }],
  existing: [
    { id: 'fx-1', description: 'Aluguel', account_id: 'acc-1', amount: 1500, date: '2026-01-05', type: 'expense', category_id: 'cat-1' },
  ],
};

const row = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  'Descrição': 'Internet', 'Valor': 99.9, 'Tipo': 'Despesa', 'Conta': 'Conta Corrente',
  'Categoria': 'Serviços', 'Dia do Mês': 10, 'Provisão': 'Não', ...over,
});

describe('parseAmount', () => {
  it.each([
    [1500, 1500],
    [-99.999, 100],
    ['R$ 1.234,56', 1234.56],
    ['1,234.56', 1234.56],
    ['99,9', 99.9],
    ['1500', 1500],
    ['-50,00', 50],
  ])('%s -> %s', (input, expected) => {
    expect(parseAmount(input)).toBe(expected);
  });

  it('texto sem número vira NaN', () => {
    expect(parseAmount('abc')).toBeNaN();
  });
});

describe('parseTransactionType', () => {
  it('aceita sinônimos em pt/en, com acento e maiúsculas', () => {
    expect(parseTransactionType('Receita')).toBe('income');
    expect(parseTransactionType(' ENTRADAS ')).toBe('income');
    expect(parseTransactionType('Saídas')).toBe('expense');
    expect(parseTransactionType('expense')).toBe('expense');
    expect(parseTransactionType('transferência')).toBeNull();
  });
});

describe('extractValue', () => {
  it('acha a coluna ignorando acento, caixa e espaços', () => {
    expect(extractValue({ ' DESCRICAO ': 'x' }, ['Descrição'])).toBe('x');
  });
  it('pula células vazias e devolve "" se nada for encontrado', () => {
    expect(extractValue({ Valor: '', Amount: 5 }, ['Valor', 'Amount'])).toBe(5);
    expect(extractValue({}, ['Valor'])).toBe('');
  });
});

describe('validateFixedRow', () => {
  it('linha válida e nova', () => {
    const r = validateFixedRow(row(), ctx);
    expect(r).toMatchObject({
      isValid: true, errors: [], accountId: 'acc-1', parsedType: 'expense',
      isDuplicate: false, resolution: 'add', valor: 99.9, diaDoMes: 10, isProvision: false,
    });
  });

  it('lê provisão "Sim" na coluna antiga (Provisão) e na nova (Valor previsto)', () => {
    expect(validateFixedRow(row({ 'Provisão': 'sim' }), ctx).isProvision).toBe(true);
    const nova = row({ 'Valor previsto': 'Sim' });
    delete (nova as Record<string, unknown>)['Provisão'];
    expect(validateFixedRow(nova, ctx).isProvision).toBe(true);
  });

  it('acumula os erros de validação', () => {
    const r = validateFixedRow({ 'Valor': 0, 'Tipo': 'outro', 'Conta': 'Inexistente', 'Dia do Mês': 32 }, ctx);
    expect(r.isValid).toBe(false);
    expect(r.errors).toEqual([
      'Descrição é obrigatória',
      'Valor inválido (deve ser > 0)',
      'Categoria é obrigatória',
      'Dia do mês inválido (1-31)',
      'Tipo inválido (use: Receita ou Despesa)',
      'Conta não encontrada',
    ]);
    expect(r.isDuplicate).toBe(false);
  });

  it('detecta duplicata (descrição/conta/dia/tipo/categoria) e sugere pular', () => {
    const r = validateFixedRow(row({ 'Descrição': ' aluguel ', 'Valor': 1600, 'Categoria': 'Habitação', 'Dia do Mês': 5 }), ctx);
    expect(r).toMatchObject({ isDuplicate: true, existingTransactionId: 'fx-1', resolution: 'skip' });
  });

  it('não é duplicata se o dia, a conta ou a categoria cadastrada diferem', () => {
    const base = { 'Descrição': 'Aluguel', 'Categoria': 'Habitação', 'Dia do Mês': 5 };
    expect(validateFixedRow(row({ ...base, 'Dia do Mês': 6 }), ctx).isDuplicate).toBe(false);
    expect(validateFixedRow(row({ ...base, 'Conta': 'Poupança' }), ctx).isDuplicate).toBe(false);
    expect(validateFixedRow(row({ ...base, 'Categoria': 'Serviços' }), ctx).isDuplicate).toBe(false);
  });

  it('categoria não cadastrada não impede a duplicata', () => {
    const r = validateFixedRow(row({ 'Descrição': 'Aluguel', 'Categoria': 'Moradia', 'Dia do Mês': 5 }), ctx);
    expect(r.isDuplicate).toBe(true);
  });
});

describe('seleção e resumo', () => {
  const t = (over: Partial<ImportedFixedTransaction>): ImportedFixedTransaction => ({
    descricao: 'x', valor: 1, tipo: 'Despesa', conta: 'c', categoria: 'k', diaDoMes: 1,
    isProvision: false, isValid: true, errors: [], isDuplicate: false, resolution: 'add', ...over,
  });
  const rows = [
    t({}),                                                                            // 0 nova
    t({ isDuplicate: true, existingTransactionId: 'e1', resolution: 'skip' }),        // 1 dup pular
    t({ isDuplicate: true, existingTransactionId: 'e2', resolution: 'replace' }),     // 2 dup substituir
    t({ isValid: false, errors: ['erro'] }),                                          // 3 inválida
    t({ isDuplicate: true, existingTransactionId: 'e3', resolution: 'replace' }),     // 4 excluída
  ];
  const excluded = new Set([4]);

  it('cria novas e substituições; ignora puladas, inválidas e excluídas', () => {
    expect(selectToCreate(rows, excluded)).toEqual([rows[0], rows[2]]);
    expect(selectToReplaceIds(rows, excluded)).toEqual(['e2']);
  });

  it('resume por situação', () => {
    expect(summarize(rows, excluded)).toEqual({ new: 1, duplicates: 2, invalid: 1, excluded: 1 });
  });
});

describe('firstOccurrenceDate', () => {
  it('usa o dia no mês atual, mesmo que já tenha passado', () => {
    expect(firstOccurrenceDate(5, new Date(2026, 11, 22))).toEqual(new Date(2026, 11, 5));
  });
  it('dia inexistente no mês vira o último dia', () => {
    expect(firstOccurrenceDate(31, new Date(2027, 1, 10))).toEqual(new Date(2027, 1, 28));
    expect(firstOccurrenceDate(31, new Date(2027, 3, 1))).toEqual(new Date(2027, 3, 30));
  });
});

describe('buildTemplateRows', () => {
  it('usa o nome da primeira conta e as colunas esperadas', () => {
    const rows = buildTemplateRows('Nubank');
    expect(rows).toHaveLength(3);
    expect(Object.keys(rows[0])).toEqual(['Descrição', 'Valor', 'Tipo', 'Conta', 'Categoria', 'Dia do Mês', 'Meses Gerados', 'Valor previsto']);
    expect(rows.every((r) => r.Conta === 'Nubank')).toBe(true);
  });
  it('modelo baixado é aceito pela própria validação', () => {
    const ctxT = { ...ctx, accounts: [{ id: 'n', name: 'Nubank' }] };
    expect(buildTemplateRows('Nubank').every((r) => validateFixedRow(r, ctxT).isValid)).toBe(true);
  });
});
