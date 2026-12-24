/**
 * Importação de transações fixas por planilha: regras PURAS (sem React, sem rede).
 *
 * Extraído de ImportFixedTransactionsModal (auditoria, item 23) sem mudar o
 * comportamento: leitura das colunas, conversão de valor (formato BR e US),
 * validação e detecção de duplicata contra as fixas já cadastradas.
 * Valores em REAIS (igual a transactions.amount).
 */

export interface ImportAccount {
  id: string;
  name: string;
}

export interface ImportCategory {
  id: string;
  name: string;
}

/** Principal de série fixa já cadastrada (para detectar duplicatas). */
export interface ExistingFixedTransaction {
  id: string;
  description: string;
  account_id: string;
  amount: number;
  date: string;
  type: string;
  category_id: string | null;
  is_provision?: boolean | null;
}

export type DuplicateResolution = 'skip' | 'add' | 'replace';

export interface ImportedFixedTransaction {
  descricao: string;
  valor: number;
  tipo: string;
  conta: string;
  categoria: string;
  diaDoMes: number;
  mesesGerados?: number;
  isProvision: boolean;
  isValid: boolean;
  errors: string[];
  accountId?: string;
  parsedType?: 'income' | 'expense';
  isDuplicate: boolean;
  existingTransactionId?: string;
  resolution: DuplicateResolution;
}

export interface FixedImportContext {
  accounts: ImportAccount[];
  categories: ImportCategory[];
  existing: ExistingFixedTransaction[];
}

const MAX_DAY_OF_MONTH = 31;
const CENTS = 100;

/** Minúsculas, sem espaços nas pontas e sem acentos (para comparar nomes). */
export function normalizeString(str: string): string {
  return str
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

export function parseTransactionType(tipo: string): 'income' | 'expense' | null {
  const normalizedType = normalizeString(tipo);
  if (['receita', 'receitas', 'income', 'entrada', 'entradas'].includes(normalizedType)) {return 'income';}
  if (['despesa', 'despesas', 'expense', 'expenses', 'saida', 'saidas'].includes(normalizedType)) {return 'expense';}
  return null;
}

export function findByName<T extends { name: string }>(items: T[], name: string): T | null {
  const normalizedName = normalizeString(name);
  return items.find((item) => normalizeString(item.name) === normalizedName) || null;
}

/**
 * Valor da primeira coluna encontrada entre `keys`. Aceita o nome exato ou
 * variações de maiúsculas, espaços e acentos. Células vazias são ignoradas.
 */
export function extractValue(row: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (row[key] !== undefined && row[key] !== null && row[key] !== '') {
      return row[key];
    }
    const normalizedKey = normalizeString(key);
    for (const rowKey of Object.keys(row)) {
      if (normalizeString(rowKey) === normalizedKey) {
        const val = row[rowKey];
        if (val !== undefined && val !== null && val !== '') {
          return val;
        }
      }
    }
  }
  return '';
}

const roundCents = (n: number): number => Math.round(Math.abs(n) * CENTS) / CENTS;

/**
 * Converte o valor da célula em reais (positivo, 2 casas).
 * Número do Excel: usado direto. Texto: "R$ 1.234,56" (BR) ou "1,234.56" (US).
 * Inválido: NaN.
 */
export function parseAmount(raw: unknown): number {
  if (typeof raw === 'number') {
    return roundCents(raw);
  }
  const cleanValor = String(raw || '0').trim().replace(/[^0-9,.-]/g, '');
  const lastComma = cleanValor.lastIndexOf(',');
  const lastDot = cleanValor.lastIndexOf('.');

  let normalizedValue: string;
  if (lastComma > lastDot) {
    normalizedValue = cleanValor.replace(/\./g, '').replace(',', '.');   // 1.234,56
  } else if (lastDot > lastComma) {
    normalizedValue = cleanValor.replace(/,/g, '');                      // 1,234.56
  } else {
    normalizedValue = cleanValor;                                        // sem separador
  }
  return roundCents(parseFloat(normalizedValue));
}

const PROVISION_YES = ['sim', 'yes', 'true', 'verdadeiro', '1', 's', 'y', 'ok'];

interface ParsedRow {
  descricao: string;
  valor: number;
  tipo: string;
  conta: string;
  categoria: string;
  diaDoMes: number;
  mesesGerados: number;
  isProvision: boolean;
}

function readRow(row: Record<string, unknown>): ParsedRow {
  const text = (keys: string[]): string => String(extractValue(row, keys) || '');
  return {
    descricao: text(['Descrição', 'Description', 'descricao', 'description']),
    valor: parseAmount(extractValue(row, ['Valor', 'Amount', 'valor', 'amount'])),
    tipo: text(['Tipo', 'Type', 'tipo', 'type']),
    conta: text(['Conta', 'Account', 'conta', 'account']),
    categoria: text(['Categoria', 'Category', 'categoria', 'category']),
    diaDoMes: parseInt(String(extractValue(row, ['Dia do Mês', 'Day of Month', 'diaDoMes', 'dia']) || '0')),
    mesesGerados: parseInt(String(extractValue(row, ['Meses Gerados', 'Generated Months', 'mesesGerados', 'meses']) || '0')),
    isProvision: PROVISION_YES.includes(normalizeString(
      text(['Valor previsto', 'Valor Previsto', 'Previsto', 'valor previsto', 'Provisão', 'Provision', 'provisao', 'provision', 'is_provision', 'provisionado', 'é provisão', 'e provisao']),
    )),
  };
}

function validationErrors(p: ParsedRow, parsedType: string | null, accountFound: boolean): string[] {
  const errors: string[] = [];
  if (!p.descricao) {errors.push('Descrição é obrigatória');}
  if (isNaN(p.valor) || p.valor <= 0) {errors.push('Valor inválido (deve ser > 0)');}
  if (!p.tipo) {errors.push('Tipo é obrigatório');}
  if (!p.conta) {errors.push('Conta é obrigatória');}
  if (!p.categoria) {errors.push('Categoria é obrigatória');}
  if (isNaN(p.diaDoMes) || p.diaDoMes < 1 || p.diaDoMes > MAX_DAY_OF_MONTH) {errors.push('Dia do mês inválido (1-31)');}
  if (!parsedType) {errors.push('Tipo inválido (use: Receita ou Despesa)');}
  if (!accountFound && p.conta) {errors.push('Conta não encontrada');}
  return errors;
}

/**
 * Mesma série já cadastrada: descrição, conta, dia do mês e tipo iguais; e
 * categoria igual quando a categoria da planilha existe no cadastro.
 */
export function findDuplicate(
  p: Pick<ParsedRow, 'descricao' | 'diaDoMes' | 'categoria'>,
  accountId: string,
  parsedType: 'income' | 'expense',
  ctx: Pick<FixedImportContext, 'categories' | 'existing'>,
): ExistingFixedTransaction | undefined {
  const categoryId = p.categoria ? findByName(ctx.categories, p.categoria)?.id : undefined;
  return ctx.existing.find((tx) =>
    normalizeString(tx.description) === normalizeString(p.descricao)
    && tx.account_id === accountId
    && parseInt(tx.date.split('-')[2], 10) === p.diaDoMes
    && tx.type === parsedType
    && (!categoryId || tx.category_id === categoryId),
  );
}

/** Valida uma linha da planilha e marca se ela duplica uma série existente. */
export function validateFixedRow(row: Record<string, unknown>, ctx: FixedImportContext): ImportedFixedTransaction {
  const p = readRow(row);
  const parsedType = parseTransactionType(p.tipo);
  const account = findByName(ctx.accounts, p.conta);
  const errors = validationErrors(p, parsedType, Boolean(account));
  const isValid = errors.length === 0;

  const existing = isValid && account && parsedType
    ? findDuplicate(p, account.id, parsedType, ctx)
    : undefined;

  return {
    ...p,
    isValid,
    errors,
    accountId: account?.id,
    parsedType: parsedType || undefined,
    isDuplicate: Boolean(existing),
    existingTransactionId: existing?.id,
    resolution: existing ? 'skip' : 'add',
  };
}

// ---------------------------------------------------------------------------
// Seleção e resumo
// ---------------------------------------------------------------------------

/** Campos comuns às linhas de qualquer importação com prévia (fixas, transações). */
export interface ReviewableRow {
  isValid: boolean;
  isDuplicate: boolean;
  existingTransactionId?: string;
  resolution: DuplicateResolution;
}

/** Linhas que serão criadas: válidas, não excluídas, com ação "adicionar" ou "substituir". */
export function selectToCreate<T extends ReviewableRow>(rows: T[], excluded: Set<number>): T[] {
  return rows.filter((t, i) => !excluded.has(i) && t.isValid && (t.resolution === 'add' || t.resolution === 'replace'));
}

/** IDs das séries existentes que serão apagadas (duplicatas com ação "substituir"). */
export function selectToReplaceIds(rows: ReviewableRow[], excluded: Set<number>): string[] {
  return rows
    .filter((t, i) => !excluded.has(i) && t.isValid && t.isDuplicate && t.resolution === 'replace' && t.existingTransactionId)
    .map((t) => t.existingTransactionId as string);
}

export interface FixedImportSummary {
  new: number;
  duplicates: number;
  invalid: number;
  excluded: number;
}

export function summarize(rows: ReviewableRow[], excluded: Set<number> = new Set()): FixedImportSummary {
  return rows.reduce<FixedImportSummary>((acc, t, i) => {
    if (excluded.has(i)) {acc.excluded++;}
    else if (!t.isValid) {acc.invalid++;}
    else if (t.isDuplicate) {acc.duplicates++;}
    else {acc.new++;}
    return acc;
  }, { new: 0, duplicates: 0, invalid: 0, excluded: 0 });
}

// ---------------------------------------------------------------------------
// Datas
// ---------------------------------------------------------------------------

/**
 * Data da 1ª ocorrência: o dia informado no mês atual (sempre no mês atual,
 * mesmo que o dia já tenha passado); se o dia não existe no mês (31 em abril),
 * o último dia do mês.
 */
export function firstOccurrenceDate(dayOfMonth: number, today: Date = new Date()): Date {
  const year = today.getFullYear();
  const month = today.getMonth();
  const date = new Date(year, month, dayOfMonth);
  return date.getMonth() === month ? date : new Date(year, month + 1, 0);
}

// ---------------------------------------------------------------------------
// Modelo para download
// ---------------------------------------------------------------------------

export const TEMPLATE_COLUMN_WIDTHS = [30, 12, 12, 25, 20, 12, 15, 12].map((wch) => ({ wch }));

export function buildTemplateRows(accountName = 'Conta Corrente'): Record<string, string | number>[] {
  const row = (descricao: string, valor: number, tipo: string, categoria: string, dia: number, meses: number, provisao: string): Record<string, string | number> => ({
    'Descrição': descricao, 'Valor': valor, 'Tipo': tipo, 'Conta': accountName,
    'Categoria': categoria, 'Dia do Mês': dia, 'Meses Gerados': meses, 'Valor previsto': provisao,
  });
  return [
    row('Aluguel', 1500.00, 'Despesa', 'Habitação', 5, 12, 'Não'),
    row('Salário', 5000.00, 'Receita', 'Salário', 1, 0, 'Não'),
    row('Internet', 99.90, 'Despesa', 'Serviços', 10, 0, 'Sim'),
  ];
}
