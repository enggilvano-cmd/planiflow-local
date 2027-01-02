/**
 * Importação de transações por planilha: regras PURAS (sem React, sem rede).
 *
 * Extraído de ImportTransactionsModal (auditoria, item 23). Correção: a detecção
 * de duplicata comparava o valor da planilha em CENTAVOS com `amount` das
 * transações existentes em REAIS, então nunca achava duplicata (reimportar a
 * mesma planilha duplicava tudo). Agora compara nas mesmas unidades.
 *
 * Unidade interna: `valor` em CENTAVOS (como antes); `toImportData` converte
 * para REAIS, que é o que o banco grava.
 */
import { isValid, parse } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { toLocalDateString } from '@/lib/dateUtils';
import type { ImportTransactionData } from '@/types';
import { parseAmount, type DuplicateResolution } from './fixedImport';

export interface TxImportAccount {
  id: string;
  name: string;
  type: string;
}

/** Transação já cadastrada, como vem do app (amount em REAIS). */
export interface ExistingTransaction {
  id: string;
  description: string;
  amount: number;
  date: Date | string;
  account_id: string;
}

export interface ImportedTransaction {
  data: string;
  descricao: string;
  categoria: string;
  tipo: string;
  conta: string;
  contaDestino?: string;
  /** CENTAVOS */
  valor: number;
  status?: string;
  parcelas?: string;
  invoiceMonth?: string;
  isFixed?: boolean;
  isProvision?: boolean;
  isValid: boolean;
  errors: string[];
  accountId?: string;
  toAccountId?: string;
  parsedDate?: Date;
  parsedType?: 'income' | 'expense' | 'transfer';
  parsedStatus?: 'completed' | 'pending';
  isDuplicate: boolean;
  existingTransactionId?: string;
  resolution: DuplicateResolution;
}

export interface TransactionImportContext {
  accounts: TxImportAccount[];
  transactions: ExistingTransaction[];
  /**
   * Lançamentos do app já casados com uma linha desta planilha. Cada um vale por
   * uma linha só: duas cobranças iguais no mesmo dia, com uma no app, deixam uma nova.
   */
  matchedIds?: Set<string>;
}

const CENTS = 100;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const EXCEL_EPOCH = new Date(1899, 11, 30);

/** Cabeçalhos aceitos (exportações em pt, en e es). */
export const HEADERS = {
  date: ['Data', 'Date', 'Fecha', 'Data da Transação', 'Data do Lançamento'],
  description: ['Descrição', 'Description', 'Descripción', 'Descrição da Transação', 'Descrição do Lançamento'],
  category: ['Categoria', 'Category', 'Categoría', 'Categoria da Transação', 'Categoria do Lançamento'],
  type: ['Tipo', 'Type'],
  account: ['Conta', 'Account', 'Cuenta', 'Conta de Origem'],
  toAccount: ['Conta Destino', 'To Account', 'Cuenta Destino', 'Conta de Destino'],
  amount: ['Valor', 'Amount', 'Valor (R$)', 'Value'],
  status: ['Status', 'Estado'],
  installments: ['Parcelas', 'Installments', 'Cuotas'],
  invoiceMonth: ['Mês Fatura', 'Invoice Month', 'Mes Factura'],
} as const;

/** Minúsculas, sem acento, espaços colapsados. */
export function normalizeText(str: string): string {
  return str
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ');
}

/** Chave de coluna: só letras e números ("Mês Fatura" -> "mesfatura"). */
export const normalizeKey = (str: string): string => normalizeText(str).replace(/[^a-z0-9]/g, '');

/** Valor da primeira coluna de `keys` presente na linha (comparando por normalizeKey). */
export function pick(row: Record<string, unknown>, keys: readonly string[]): unknown {
  const byKey = new Map<string, unknown>();
  for (const k of Object.keys(row)) {
    byKey.set(normalizeKey(k), row[k]);
  }
  for (const key of keys) {
    const nk = normalizeKey(key);
    if (byKey.has(nk)) {
      return byKey.get(nk);
    }
  }
  return '';
}

export function parseTxType(tipo: string): 'income' | 'expense' | 'transfer' | null {
  const t = normalizeText(tipo);
  if (['receita', 'receitas', 'income', 'entrada', 'entradas', 'ingreso', 'ingresos'].includes(t)) {return 'income';}
  if (['despesa', 'despesas', 'expense', 'expenses', 'saida', 'saidas', 'gasto', 'gastos'].includes(t)) {return 'expense';}
  if (['transferencia', 'transfer', 'transferir'].includes(t)) {return 'transfer';}
  return null;
}

/** Status vazio = concluída. */
export function parseStatus(status: string): 'completed' | 'pending' | null {
  if (!status) {return 'completed';}
  const s = normalizeText(status);
  if (['concluida', 'completed', 'finalizada', 'completada'].includes(s)) {return 'completed';}
  if (['pendente', 'pending', 'em andamento'].includes(s)) {return 'pending';}
  return null;
}

function findAccount(accounts: TxImportAccount[], name: string): TxImportAccount | null {
  const n = name.toLowerCase().trim();
  return accounts.find((a) => a.name.toLowerCase().trim() === n) || null;
}

const excelSerialToDate = (serial: number): Date => new Date(EXCEL_EPOCH.getTime() + serial * MS_PER_DAY);

const DATE_FORMATS = ['dd/MM/yyyy', 'dd.MM.yyyy', 'dd/MM/yy', 'yyyy-MM-dd', 'MM/dd/yyyy', 'dd-MM-yyyy', 'yyyy/MM/dd', 'd/M/yyyy', 'd/M/yy'];

/** Data da célula: número serial do Excel ou texto em vários formatos (dd/MM/yyyy primeiro). */
export function parseDate(value: unknown): Date | null {
  if (typeof value === 'number') {
    const d = excelSerialToDate(value);
    return isValid(d) ? d : null;
  }
  if (typeof value !== 'string') {return null;}
  const str = value.trim();
  if (!str) {return null;}
  for (const fmt of DATE_FORMATS) {
    const parsed = parse(str, fmt, new Date(), { locale: ptBR });
    if (isValid(parsed)) {return parsed;}
  }
  const auto = new Date(str);
  return isValid(auto) ? auto : null;
}

const yearMonth = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

const MONTH_ABBR: Record<string, string> = {
  jan: '01', fev: '02', mar: '03', abr: '04', mai: '05', jun: '06',
  jul: '07', ago: '08', set: '09', out: '10', nov: '11', dez: '12',
};
const TWO_DIGIT_YEAR_PIVOT = 50;

/** "abr/25" -> "2025-04"; ano de 2 dígitos: < 50 no século atual, senão no anterior. */
function parseMonthAbbr(str: string, now: Date): string | undefined {
  const m = str.toLowerCase().match(/^([a-z]{3})[/-]?(\d{2,4})$/);
  if (!m || !MONTH_ABBR[m[1]]) {return undefined;}
  let year = m[2];
  if (year.length === 2) {
    const century = Math.floor(now.getFullYear() / CENTS) * CENTS;
    const y = parseInt(year, 10);
    year = String(y < TWO_DIGIT_YEAR_PIVOT ? century + y : century - CENTS + y);
  }
  return `${year}-${MONTH_ABBR[m[1]]}`;
}

/**
 * Mês da fatura em "YYYY-MM". Aceita: serial do Excel, Date, "2025-04",
 * "4/2025", "2025/4", "4" (ano atual), "abr/25", ou uma data completa.
 * Formato não reconhecido: undefined.
 */
export function parseInvoiceMonth(value: unknown, now: Date = new Date()): string | undefined {
  if (!value) {return undefined;}
  if (typeof value === 'number') {
    const d = excelSerialToDate(value);
    return isValid(d) ? yearMonth(d) : undefined;
  }
  if (value instanceof Date) {
    return isValid(value) ? yearMonth(value) : undefined;
  }
  if (typeof value !== 'string') {return undefined;}

  const str = value.trim();
  if (!str) {return undefined;}
  if (/^\d{4}-\d{2}$/.test(str)) {return str;}

  const mmYyyy = str.match(/^(\d{1,2})[/-](\d{4})$/);
  if (mmYyyy) {return `${mmYyyy[2]}-${mmYyyy[1].padStart(2, '0')}`;}

  const yyyyMm = str.match(/^(\d{4})[/.](\d{1,2})$/);
  if (yyyyMm) {return `${yyyyMm[1]}-${yyyyMm[2].padStart(2, '0')}`;}

  if (/^\d{1,2}$/.test(str)) {return `${now.getFullYear()}-${str.padStart(2, '0')}`;}

  const abbr = parseMonthAbbr(str, now);
  if (abbr) {return abbr;}

  const d = parseDate(str);
  return d ? yearMonth(d) : undefined;
}

/** Colunas obrigatórias ausentes (como chaves normalizadas). */
export function missingRequiredHeaders(headers: string[]): string[] {
  const present = new Set(headers.map(normalizeKey));
  return ['Data', 'Descrição', 'Categoria', 'Tipo', 'Conta', 'Valor'].map(normalizeKey).filter((h) => !present.has(h));
}

/** Dia de calendário local "YYYY-MM-DD" (aceita Date ou texto ISO). */
function dayKey(d: Date | string): string {
  return typeof d === 'string' ? d.slice(0, 10) : toLocalDateString(d);
}

/** Mesma conta, mesmo dia, mesmo valor e mesma descrição (sem diferenciar maiúsculas). */
export function findDuplicateTx(
  candidate: { descricao: string; valorCents: number; date: Date; accountId: string },
  transactions: ExistingTransaction[],
  matchedIds?: ReadonlySet<string>,
): ExistingTransaction | undefined {
  const day = toLocalDateString(candidate.date);
  const desc = candidate.descricao.trim().toLowerCase();
  return transactions.find((tx) =>
    !matchedIds?.has(tx.id)
    && tx.account_id === candidate.accountId
    && dayKey(tx.date) === day
    && Math.round(Math.abs(tx.amount) * CENTS) === candidate.valorCents   // amount em REAIS
    && (tx.description || '').trim().toLowerCase() === desc,
  );
}

interface RowFields {
  dataRaw: unknown;
  data: string;
  descricao: string;
  categoria: string;
  tipo: string;
  conta: string;
  contaDestino: string;
  valor: number;
  status: string;
  parcelas: string;
  invoiceMonthRaw: unknown;
}

function readRow(row: Record<string, unknown>): RowFields {
  const text = (keys: readonly string[]): string => String(pick(row, keys) || '');
  const dataRaw = pick(row, HEADERS.date);
  return {
    dataRaw,
    data: dataRaw ? String(dataRaw) : '',
    descricao: text(HEADERS.description),
    categoria: text(HEADERS.category),
    tipo: text(HEADERS.type),
    conta: text(HEADERS.account),
    contaDestino: text(HEADERS.toAccount),
    valor: Math.round(parseAmount(pick(row, HEADERS.amount)) * CENTS),
    status: String(pick(row, HEADERS.status) || 'completed'),
    parcelas: text(HEADERS.installments),
    invoiceMonthRaw: pick(row, HEADERS.invoiceMonth),
  };
}

function requiredFieldErrors(f: RowFields): string[] {
  const errors: string[] = [];
  if (!f.data) {errors.push('Data é obrigatória');}
  if (!f.descricao) {errors.push('Descrição é obrigatória');}
  if (!f.categoria) {errors.push('Categoria é obrigatória');}
  if (!f.tipo) {errors.push('Tipo é obrigatório');}
  if (!f.conta) {errors.push('Conta é obrigatória');}
  if (isNaN(f.valor)) {errors.push('Valor inválido. Deve ser um número');}
  else if (f.valor <= 0) {errors.push('Valor deve ser maior que zero');}
  return errors;
}

/** Valida uma linha da planilha e marca se ela duplica uma transação existente. */
export function validateTransactionRow(row: Record<string, unknown>, ctx: TransactionImportContext): ImportedTransaction {
  const f = readRow(row);
  const errors = requiredFieldErrors(f);

  const parsedDate = parseDate(f.dataRaw);
  if (!parsedDate) {errors.push('Formato de data inválido. Use dd/MM/yyyy ou deixe o Excel formatar como data');}

  const parsedType = parseTxType(f.tipo);
  if (!parsedType) {errors.push('Tipo inválido. Use: Receita, Despesa ou Transferência');}

  const account = findAccount(ctx.accounts, f.conta);
  if (!account) {errors.push('Conta não encontrada. Verifique se a conta existe');}

  let toAccountId: string | undefined;
  if (parsedType === 'transfer' && f.contaDestino) {
    toAccountId = findAccount(ctx.accounts, f.contaDestino)?.id;
    if (!toAccountId) {errors.push(`Conta destino '${f.contaDestino}' não encontrada.`);}
  }

  const parsedStatus = parseStatus(f.status);
  if (!parsedStatus) {errors.push('Status inválido. Use: Concluída ou Pendente');}

  const isValidRow = errors.length === 0;

  // Aviso não bloqueia: o campo é só ignorado
  const invoiceMonth = parseInvoiceMonth(f.invoiceMonthRaw);
  if (f.invoiceMonthRaw && !invoiceMonth) {
    errors.push('Aviso: Formato de mês de fatura inválido. Use YYYY-MM ou MM/YYYY. Campo será ignorado.');
  }

  const existing = isValidRow && parsedDate && account
    ? findDuplicateTx({ descricao: f.descricao, valorCents: f.valor, date: parsedDate, accountId: account.id }, ctx.transactions, ctx.matchedIds)
    : undefined;
  if (existing) {ctx.matchedIds?.add(existing.id);}

  return {
    data: f.data,
    descricao: f.descricao,
    categoria: f.categoria,
    tipo: f.tipo,
    conta: f.conta,
    contaDestino: f.contaDestino,
    valor: f.valor,
    status: f.status,
    parcelas: f.parcelas,
    invoiceMonth,
    isFixed: false,
    isProvision: false,
    isValid: isValidRow,
    errors,
    accountId: account?.id,
    toAccountId,
    parsedDate: parsedDate || undefined,
    parsedType: parsedType || undefined,
    parsedStatus: parsedStatus || undefined,
    isDuplicate: Boolean(existing),
    existingTransactionId: existing?.id,
    resolution: existing ? 'skip' : 'add',
  };
}

/** "2/3" -> { current: 2, total: 3 }; outro formato -> vazio. */
function parseInstallments(parcelas?: string): { current?: number; total?: number } {
  if (!parcelas || !parcelas.trim() || !parcelas.includes('/')) {return {};}
  const [cur, tot] = parcelas.split('/');
  return { current: parseInt(cur, 10) || undefined, total: parseInt(tot, 10) || undefined };
}

/**
 * Linha validada -> dados para gravar (amount em REAIS).
 * Transferência sem conta destino vira receita (comportamento original).
 */
export function toImportData(t: ImportedTransaction): ImportTransactionData {
  const type = t.parsedType === 'transfer' && !t.toAccountId ? 'income' : t.parsedType;
  const inst = parseInstallments(t.parcelas);
  return {
    description: t.descricao.trim(),
    amount: Math.round(Math.abs(t.valor)) / CENTS,
    category: t.categoria.trim(),
    type: type as 'income' | 'expense' | 'transfer',
    account_id: t.accountId as string,
    to_account_id: t.toAccountId,
    date: (t.parsedDate ? toLocalDateString(t.parsedDate) : undefined) as string,
    status: t.parsedStatus as 'completed' | 'pending',
    installments: inst.total,
    current_installment: inst.current,
    invoice_month: t.invoiceMonth && t.invoiceMonth.trim() ? t.invoiceMonth.trim() : undefined,
    is_fixed: undefined,
    is_provision: undefined,
  };
}

export type PreviewFilter = 'all' | 'invalid' | 'transfers' | 'valid';

export function filterPreview(rows: ImportedTransaction[], filter: PreviewFilter): ImportedTransaction[] {
  switch (filter) {
    case 'invalid': return rows.filter((t) => !t.isValid);
    case 'transfers': return rows.filter((t) => t.parsedType === 'transfer' || t.tipo?.toLowerCase().includes('transfer'));
    case 'valid': return rows.filter((t) => t.isValid && !t.isDuplicate);
    default: return rows;
  }
}

// ---------------------------------------------------------------------------
// Modelo para download
// ---------------------------------------------------------------------------

export const TX_TEMPLATE_COLUMN_WIDTHS = [12, 30, 20, 15, 25, 25, 15, 12, 12, 12].map((wch) => ({ wch }));

export function buildTransactionTemplateRows(accounts: TxImportAccount[]): Record<string, string | number>[] {
  const nameOf = (type: string, fallback: string): string => accounts.find((a) => a.type === type)?.name || fallback;
  const checking = nameOf('checking', 'Conta Corrente');
  const savings = nameOf('savings', 'Poupança');
  const credit = nameOf('credit', 'Cartão de Crédito');

  const row = (data: string, desc: string, cat: string, tipo: string, conta: string, destino: string,
    valor: number, status: string, parcelas = '', fatura = ''): Record<string, string | number> => ({
    'Data': data, 'Descrição': desc, 'Categoria': cat, 'Tipo': tipo, 'Conta': conta,
    'Conta Destino': destino, 'Valor': valor, 'Status': status, 'Parcelas': parcelas, 'Mês Fatura': fatura,
  });

  return [
    row('15/03/2024', 'Salário', 'Salário', 'Receita', checking, '', 5000.00, 'Concluída'),
    row('16/03/2024', 'Supermercado', 'Alimentação', 'Despesa', checking, '', 150.50, 'Concluída'),
    row('17/03/2024', 'Transferência para Poupança', 'Transferência', 'Transferência', checking, savings, 1000.00, 'Concluída'),
    row('18/03/2024', 'Notebook - Parcela 1', 'Eletrônicos', 'Despesa', credit, '', 400.00, 'Pendente', '1/3', '2024-03'),
    row('18/03/2024', 'Notebook - Parcela 2', 'Eletrônicos', 'Despesa', credit, '', 400.00, 'Pendente', '2/3', '2024-04'),
    row('18/03/2024', 'Notebook - Parcela 3', 'Eletrônicos', 'Despesa', credit, '', 400.00, 'Pendente', '3/3', '2024-05'),
  ];
}
