import { describe, it, expect } from 'vitest';
import {
  buildTransactionTemplateRows,
  filterPreview,
  HEADERS,
  missingRequiredHeaders,
  parseDate,
  parseInvoiceMonth,
  parseStatus,
  parseTxType,
  pick,
  toImportData,
  validateTransactionRow,
  type TransactionImportContext,
} from '@/lib/import/transactionImport';

const ctx: TransactionImportContext = {
  accounts: [
    { id: 'acc-1', name: 'Conta Corrente', type: 'checking' },
    { id: 'acc-2', name: 'Poupança', type: 'savings' },
    { id: 'acc-3', name: 'Cartão', type: 'credit' },
  ],
  // como vem do app: amount em REAIS (despesa negativa), date como Date local
  transactions: [
    { id: 'tx-1', description: 'Supermercado', amount: -150.5, date: new Date(2026, 2, 16), account_id: 'acc-1' },
    { id: 'tx-2', description: 'Salário', amount: 5000, date: '2026-03-15', account_id: 'acc-1' },
  ],
};

const row = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  'Data': '20/03/2026', 'Descrição': 'Padaria', 'Categoria': 'Alimentação', 'Tipo': 'Despesa',
  'Conta': 'Conta Corrente', 'Valor': 12.34, ...over,
});

describe('duplicatas (regressão: centavos x reais)', () => {
  it('reconhece duplicata com amount em reais e valor da planilha em texto BR', () => {
    const r = validateTransactionRow(row({ 'Data': '16/03/2026', 'Descrição': ' supermercado ', 'Valor': '150,50' }), ctx);
    expect(r).toMatchObject({ isValid: true, isDuplicate: true, existingTransactionId: 'tx-1', resolution: 'skip' });
  });

  it('reconhece duplicata com data existente em texto ISO e valor numérico', () => {
    const r = validateTransactionRow(row({ 'Data': '15/03/2026', 'Descrição': 'Salário', 'Tipo': 'Receita', 'Valor': 5000 }), ctx);
    expect(r.existingTransactionId).toBe('tx-2');
  });

  it('não é duplicata com valor, dia, conta ou descrição diferentes', () => {
    const base = { 'Data': '16/03/2026', 'Descrição': 'Supermercado', 'Valor': 150.5 };
    expect(validateTransactionRow(row({ ...base, 'Valor': 150.51 }), ctx).isDuplicate).toBe(false);
    expect(validateTransactionRow(row({ ...base, 'Data': '17/03/2026' }), ctx).isDuplicate).toBe(false);
    expect(validateTransactionRow(row({ ...base, 'Conta': 'Poupança' }), ctx).isDuplicate).toBe(false);
    expect(validateTransactionRow(row({ ...base, 'Descrição': 'Feira' }), ctx).isDuplicate).toBe(false);
  });
});

describe('cobranças iguais no mesmo dia', () => {
  const linha = row({ 'Data': '16/03/2026', 'Descrição': 'Supermercado', 'Valor': '150,50' });

  it('com uma no app e duas na planilha, só a primeira é duplicata', () => {
    const c = { ...ctx, matchedIds: new Set<string>() };
    expect([1, 2].map(() => validateTransactionRow(linha, c).isDuplicate)).toEqual([true, false]);
  });

  it('com as duas no app, as duas são duplicatas e apontam para lançamentos diferentes', () => {
    const igual = { ...validateTransactionRow(linha, ctx) };
    const original = ctx.transactions.find((t) => t.id === igual.existingTransactionId)!;
    const c = { ...ctx, transactions: [original, { ...original, id: 'gemea' }], matchedIds: new Set<string>() };
    expect([1, 2].map(() => validateTransactionRow(linha, c).existingTransactionId)).toEqual([original.id, 'gemea']);
  });
});

describe('validateTransactionRow', () => {
  it('linha válida: valor em centavos, status padrão concluída', () => {
    expect(validateTransactionRow(row(), ctx)).toMatchObject({
      isValid: true, errors: [], valor: 1234, parsedType: 'expense', parsedStatus: 'completed',
      accountId: 'acc-1', isDuplicate: false, resolution: 'add',
    });
  });

  it('acumula erros', () => {
    const r = validateTransactionRow({ 'Data': 'ontem', 'Tipo': 'x', 'Conta': 'Nenhuma', 'Valor': 'abc', 'Status': 'talvez' }, ctx);
    expect(r.isValid).toBe(false);
    expect(r.errors).toEqual([
      'Descrição é obrigatória',
      'Categoria é obrigatória',
      'Valor inválido. Deve ser um número',
      'Formato de data inválido. Use dd/MM/yyyy ou deixe o Excel formatar como data',
      'Tipo inválido. Use: Receita, Despesa ou Transferência',
      'Conta não encontrada. Verifique se a conta existe',
      'Status inválido. Use: Concluída ou Pendente',
    ]);
  });

  it('valor zero é recusado', () => {
    expect(validateTransactionRow(row({ 'Valor': 0 }), ctx).errors).toContain('Valor deve ser maior que zero');
  });

  it('transferência: conta destino resolvida ou erro', () => {
    expect(validateTransactionRow(row({ 'Tipo': 'Transferência', 'Conta Destino': 'Poupança' }), ctx).toAccountId).toBe('acc-2');
    const bad = validateTransactionRow(row({ 'Tipo': 'Transferência', 'Conta Destino': 'Nada' }), ctx);
    expect(bad.isValid).toBe(false);
    expect(bad.errors).toContain("Conta destino 'Nada' não encontrada.");
  });

  it('mês de fatura inválido gera aviso mas não invalida a linha', () => {
    const r = validateTransactionRow(row({ 'Mês Fatura': 'xyz' }), ctx);
    expect(r.isValid).toBe(true);
    expect(r.invoiceMonth).toBeUndefined();
    expect(r.errors[0]).toMatch(/^Aviso/);
  });
});

describe('leitura de colunas e campos', () => {
  it('pick ignora acentos, caixa e pontuação no cabeçalho', () => {
    expect(pick({ 'MES-FATURA': '2026-04' }, ['Mês Fatura'])).toBe('2026-04');
    expect(pick({ 'Valor (R$)': 10 }, ['Valor', 'Valor (R$)'])).toBe(10);
  });

  it('aceita as colunas com o nome antigo (Transação) e o novo (Lançamento)', () => {
    expect(pick({ 'Data da Transação': '01/12/2026' }, HEADERS.date)).toBe('01/12/2026');
    expect(pick({ 'Data do Lançamento': '02/12/2026' }, HEADERS.date)).toBe('02/12/2026');
    expect(pick({ 'Descrição do Lançamento': 'Mercado' }, HEADERS.description)).toBe('Mercado');
    expect(pick({ 'Categoria da Transação': 'Casa' }, HEADERS.category)).toBe('Casa');
  });

  it('tipos e status', () => {
    expect(parseTxType('Gastos')).toBe('expense');
    expect(parseTxType('Transferência')).toBe('transfer');
    expect(parseStatus('')).toBe('completed');
    expect(parseStatus('Pendente')).toBe('pending');
    expect(parseStatus('x')).toBeNull();
  });

  it('datas: texto BR e serial do Excel', () => {
    expect(parseDate('05/04/2026')).toEqual(new Date(2026, 3, 5));
    expect(parseDate(46117)?.getFullYear()).toBe(2026);
    expect(parseDate('')).toBeNull();
    expect(parseDate('não é data')).toBeNull();
  });

  it.each([
    ['2026-04', '2026-04'],
    ['4/2026', '2026-04'],
    ['2026/4', '2026-04'],
    ['abr/25', '2025-04'],
    ['dez/99', '1999-12'],
    ['7', '2026-07'],
    ['15/08/2026', '2026-08'],
  ])('mês de fatura %s -> %s', (input, expected) => {
    expect(parseInvoiceMonth(input, new Date(2026, 0, 1))).toBe(expected);
  });

  it('colunas obrigatórias ausentes', () => {
    expect(missingRequiredHeaders(['Data', 'Descrição', 'Categoria', 'Tipo', 'Conta', 'Valor'])).toEqual([]);
    expect(missingRequiredHeaders(['data', 'descricao', 'Conta'])).toEqual(['categoria', 'tipo', 'valor']);
  });
});

describe('toImportData', () => {
  it('converte para reais, data local e parcelas', () => {
    const r = validateTransactionRow(row({ 'Valor': '1.234,56', 'Parcelas': '2/3', 'Mês Fatura': '2026-04', 'Conta': 'Cartão' }), ctx);
    expect(toImportData(r)).toMatchObject({
      description: 'Padaria', amount: 1234.56, category: 'Alimentação', type: 'expense',
      account_id: 'acc-3', date: '2026-03-20', status: 'completed',
      installments: 3, current_installment: 2, invoice_month: '2026-04',
    });
  });

  it('transferência sem conta destino vira receita (comportamento original)', () => {
    const r = validateTransactionRow(row({ 'Tipo': 'Transferência' }), ctx);
    expect(toImportData(r).type).toBe('income');
  });
});

describe('filtro da prévia e modelo', () => {
  it('filtra válidas, com erro e transferências', () => {
    const rows = [
      validateTransactionRow(row(), ctx),
      validateTransactionRow(row({ 'Conta': 'x' }), ctx),
      validateTransactionRow(row({ 'Tipo': 'Transferência', 'Conta Destino': 'Poupança' }), ctx),
    ];
    expect(filterPreview(rows, 'valid')).toHaveLength(2);
    expect(filterPreview(rows, 'invalid')).toEqual([rows[1]]);
    expect(filterPreview(rows, 'transfers')).toEqual([rows[2]]);
    expect(filterPreview(rows, 'all')).toBe(rows);
  });

  it('modelo usa as contas do usuário por tipo e é aceito pela validação', () => {
    const tpl = buildTransactionTemplateRows(ctx.accounts);
    expect(tpl).toHaveLength(6);
    expect(tpl[2]['Conta Destino']).toBe('Poupança');
    expect(tpl.every((r) => validateTransactionRow(r, { ...ctx, transactions: [] }).isValid)).toBe(true);
  });
});
