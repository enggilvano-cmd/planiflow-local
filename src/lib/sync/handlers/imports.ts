/**
 * Importações feitas offline: transações, categorias e contas.
 */
import { supabase } from '@/integrations/supabase/client';
import type { TablesInsert } from '@/integrations/supabase/types';
import type { Account, ImportTransactionData } from '@/types';
import { toast } from 'sonner';
import { offlineDatabase } from '../../offlineDatabase';
import { logger } from '../../logger';
import { handleError } from '../../errorUtils';
import { toLocalDateString } from '@/lib/dateUtils';
import { billPaymentInvoiceMonth, detectTransferPairs, isBillPaymentPair, type DetectedTransferPair } from '@/lib/import/transferPairs';
import { assertDbOk, assertInvokeOk, ensureClientIdList, timed, type SyncHandler, type SyncPayload } from '../syncShared';

const WARNING_DURATION_MS = 15000;
const MAX_ERROR_TEXT = 200;

/**
 * Exclui as transações substituídas ANTES de importar: importar por cima de
 * transações que deveriam ter sido substituídas gera duplicatas. Repetir é
 * seguro: a função trata "Transaction not found" como sucesso.
 */
async function deleteReplaced(ids: string[]): Promise<void> {
  for (const txId of ids) {
    await assertInvokeOk(
      await timed(
        supabase.functions.invoke('atomic-delete-transaction', { body: { transaction_id: txId, scope: 'current' } }),
        `Delete replaced transaction ${txId} timed out after 30s`
      ),
      `Excluir lançamento substituído ${txId}`
    );
  }
}

/** Parcela/fatura gravadas depois da criação atômica. Falha aqui não relança (duplicaria). */
async function saveImportMetadata(transactionId: string, row: SyncPayload, errors: string[]): Promise<void> {
  if (!(row.installments || row.current_installment || row.invoice_month)) {return;}
  const updates: Record<string, unknown> = {};
  if (row.installments) {updates.installments = row.installments;}
  if (row.current_installment) {updates.current_installment = row.current_installment;}
  if (row.invoice_month) {
    updates.invoice_month = row.invoice_month;
    updates.invoice_month_overridden = true;
  }
  const { error } = await timed(
    // eslint-disable-next-line no-restricted-syntax -- só metadados da importação após criação atômica; não altera valor/status
    supabase.from('transactions').update(updates).eq('id', transactionId),
    `Import metadata update timed out after 30s`
  );
  if (error) {
    logger.error(`Transação "${row.description}" importada sem parcela/fatura: ${error.message}`);
    errors.push(`Metadados de "${row.description}": ${error.message}`);
  }
}

interface ImportTally {
  successCount: number;
  failCount: number;
  /** falhas que vale tentar de novo */
  serverFailCount: number;
  serverIsIdempotent: boolean;
  errors: string[];
}

/** Cria uma linha via atomic-transaction (com chave própria) e grava os metadados. */
async function importRow(row: SyncPayload, clientId: string, categoryMap: Map<string, string>, t: ImportTally): Promise<void> {
  const categoryId = row.category ? categoryMap.get(row.category) || null : null;
  if (row.category && !categoryId) {
    logger.warn(`Category "${row.category}" not found locally. Skipping transaction import for "${row.description}".`);
    t.failCount++;
    t.errors.push(`Categoria "${row.category}" não encontrada ("${row.description}")`);
    return;
  }
  try {
    const { data, error } = await timed(
      supabase.functions.invoke('atomic-transaction', {
        body: {
          client_id: clientId,
          transaction: {
            description: row.description,
            amount: row.amount,
            date: row.date,
            type: row.type,
            category_id: categoryId,
            account_id: row.account_id,
            status: row.status || 'completed',
          },
        },
      }),
      `Import transaction invocation timed out after 30s`
    );
    if (error) {throw error;}

    const response = data as { transaction?: { id: string }; replayed?: boolean };
    // A Edge Function nova sempre devolve `replayed`; a antiga ignora client_id
    if (typeof response?.replayed !== 'boolean') {t.serverIsIdempotent = false;}
    if (response?.transaction?.id) {
      await saveImportMetadata(response.transaction.id, row, t.errors);
    }
    t.successCount++;
  } catch (err: unknown) {
    const { message } = handleError(err);
    logger.error(`Failed to import transaction "${row.description}": ${message}`);
    t.failCount++;
    t.serverFailCount++;
    t.errors.push(message);
  }
}

/**
 * Grava as duas pontas de uma transferência de uma vez, como na importação com
 * internet; para cartão, como pagamento de fatura. `atomic-transaction` só
 * aceita receita e despesa e recusava essas linhas.
 */
async function importPair(pair: DetectedTransferPair, clientId: string, creditIds: ReadonlySet<string>, t: ImportTally): Promise<void> {
  const { expense, income } = pair;
  const amount = Math.abs(expense.amount);
  const isPending = expense.status === 'pending' || income.status === 'pending';
  try {
    const request = isBillPaymentPair(pair, creditIds)
      ? supabase.functions.invoke('atomic-pay-bill', {
        body: {
          client_id: clientId,
          credit_account_id: income.account_id,
          debit_account_id: expense.account_id,
          amount,
          payment_date: expense.date,
          description: expense.description,
          invoice_month: billPaymentInvoiceMonth(pair),
        },
      })
      : supabase.functions.invoke('atomic-transfer', {
        body: {
          client_id: clientId,
          transfer: {
            from_account_id: expense.account_id,
            to_account_id: income.account_id,
            amount,
            date: expense.date,
            outgoing_description: expense.description,
            incoming_description: income.description,
            status: isPending ? 'pending' : 'completed',
          },
        },
      });
    await assertInvokeOk(await timed(request, 'Import transfer invocation timed out after 30s'), `Transferência "${expense.description}"`);
    t.successCount++;
  } catch (err: unknown) {
    const { message } = handleError(err);
    logger.error(`Failed to import transfer "${expense.description}": ${message}`);
    t.failCount++;
    t.serverFailCount++;
    t.errors.push(message);
  }
}

/** Importa os pares e devolve as linhas que eles consumiram. */
async function importPairs(rows: ImportTransactionData[], keys: string[], userId: string, t: ImportTally): Promise<Set<ImportTransactionData>> {
  const used = new Set<ImportTransactionData>();
  const isInstallment = (r: ImportTransactionData): boolean => Boolean(r.current_installment && r.installments && r.installments > 1);
  const { pairs } = detectTransferPairs(rows.filter((r) => !isInstallment(r)));
  if (pairs.length === 0) {return used;}

  const credit = await timed(
    supabase.from('accounts').select('id').eq('user_id', userId).eq('type', 'credit'),
    'Credit accounts lookup timed out after 30s'
  );
  assertDbOk(credit, 'Buscar cartões');
  const creditIds = new Set((credit.data ?? []).map((a) => a.id));

  for (const pair of pairs) {
    used.add(pair.expense);
    used.add(pair.income);
    // A chave da linha de saída identifica o par: reenviar não duplica
    await importPair(pair, keys[rows.indexOf(pair.expense)], creditIds, t);
  }
  return used;
}

export const syncImportTransactions: SyncHandler = async ({ operation, payload, userId }) => {
  const { transactions, replace_ids = [] } = payload;
  if (!transactions || !Array.isArray(transactions)) {
    throw new Error('Invalid payload for import_transactions');
  }
  await deleteReplaced(replace_ids);

  const localCategories = await offlineDatabase.getCategories(userId);
  const categoryMap = new Map<string, string>(localCategories.map((cat) => [cat.name, cat.id]));
  const tally: ImportTally = { successCount: 0, failCount: 0, serverFailCount: 0, serverIsIdempotent: true, errors: [] };
  // Uma chave por linha: reenviar a importação não duplica as linhas que já entraram
  const rowKeys = await ensureClientIdList(operation, payload, transactions.length);

  const paired: Set<unknown> = payload.pair_transfers
    ? await importPairs(transactions, rowKeys, userId, tally)
    : new Set();
  for (const [rowIndex, row] of transactions.entries()) {
    if (paired.has(row)) {continue;}
    await importRow(row, rowKeys[rowIndex], categoryMap, tally);
  }

  const { successCount, failCount, serverFailCount, serverIsIdempotent, errors } = tally;
  if (successCount === 0 && failCount > 0) {
    throw new Error(`Todos os ${failCount} lançamentos falharam na importação. Erros: ${errors.slice(0, 3).join(', ')}`);
  }
  // Servidor idempotente: relançar faz a fila tentar só o que falhou de novo
  // (as linhas que já entraram voltam como "replayed", sem duplicar).
  if (serverFailCount > 0 && serverIsIdempotent) {
    throw new Error(
      `Importação: ${serverFailCount} linha(s) falharam e serão tentadas de novo. ` +
      `${errors.slice(0, 2).join('; ').substring(0, MAX_ERROR_TEXT)}`
    );
  }
  if (failCount > 0 || errors.length > 0) {
    logger.warn(`Importação parcial: ${successCount} sucessos, ${failCount} falhas.`, errors);
    // Servidor sem idempotência: relançar reimportaria as que passaram (duplicatas).
    toast.warning(
      `Importação sincronizada com problemas: ${successCount} ok, ${failCount} falharam. ` +
      `${errors.slice(0, 2).join('; ').substring(0, MAX_ERROR_TEXT)}`,
      { duration: WARNING_DURATION_MS }
    );
  }
};

export const syncImportCategories: SyncHandler = async ({ payload, userId }) => {
  const { categories, updates = [] } = payload;
  if (!categories || !Array.isArray(categories)) {
    throw new Error('Invalid payload for import_categories');
  }
  // Atualizações antes das criações: se uma falhar, repetir a operação não duplica categorias
  for (const { id, ...fields } of updates) {
    assertDbOk(
      await timed(
        supabase.from('categories').update(fields).eq('id', id).eq('user_id', userId),
        `Update category "${fields.name}" timed out after 30s`
      ),
      `Atualizar categoria ${fields.name}`
    );
  }
  if (categories.length === 0 && updates.length > 0) {return;}
  let successCount = 0;
  for (const category of categories) {
    try {
      const { error } = await timed(
        supabase.from('categories').insert({ ...category, user_id: userId }),
        `Import category "${category.name}" timed out after 30s`
      );
      if (error) {throw error;}
      successCount++;
    } catch (err) {
      // Continua com as próximas em vez de falhar a operação inteira
      logger.warn(`Failed to import category "${category.name}":`, err);
    }
  }
  if (successCount === 0) {
    throw new Error('Nenhuma categoria foi importada com sucesso');
  }
  logger.info(`Successfully imported ${successCount}/${categories.length} categories`);
};

/**
 * Histórico de "Saldo Inicial" das contas importadas com saldo. As contas já
 * foram criadas com esse saldo, então o lançamento não o altera.
 */
async function createInitialBalances(accounts: Account[], userId: string): Promise<void> {
  const rows = accounts
    .filter((acc) => acc.balance !== 0)
    .map((acc) => {
      const isIncome = acc.balance > 0;
      const amount = Math.abs(acc.balance);
      return {
        user_id: userId,
        description: 'Saldo Inicial',
        amount: isIncome ? amount : -amount,
        date: toLocalDateString(new Date()),
        type: isIncome ? 'income' : 'expense',
        account_id: acc.id,
        status: 'completed',
        category_id: null,
      };
    });
  if (rows.length === 0) {return;}

  const { error } = await timed(
    // eslint-disable-next-line no-restricted-syntax -- histórico de Saldo Inicial de contas importadas, criadas já com esse saldo
    supabase.from('transactions').insert(rows as TablesInsert<'transactions'>[]),
    'Create initial balance transactions timed out after 30s'
  );
  if (error) {
    logger.error('Failed to create initial balance transactions for imported accounts in sync', error);
    toast.warning(
      `Contas importadas, mas o "Saldo Inicial" não foi registrado (${error.message}). Confira os saldos.`,
      { duration: WARNING_DURATION_MS }
    );
  }
}

export const syncImportAccounts: SyncHandler = async ({ payload, userId }) => {
  const { accounts, updates = [] } = payload;
  if (!accounts || !Array.isArray(accounts)) {
    throw new Error('Invalid payload for import_accounts');
  }
  // Atualizações antes das criações: se uma falhar, repetir a operação não duplica contas
  for (const { id, ...fields } of updates) {
    assertDbOk(
      await timed(
        supabase.from('accounts').update(fields).eq('id', id).eq('user_id', userId),
        `Update account "${fields.name}" timed out after 30s`
      ),
      `Atualizar conta ${fields.name}`
    );
  }
  if (accounts.length === 0 && updates.length > 0) {return;}
  let successCount = 0;
  const created: Account[] = [];
  for (const account of accounts) {
    try {
      const { data, error } = await timed(
        supabase.from('accounts').insert({ ...account, user_id: userId }).select().single(),
        `Import account "${account.name}" timed out after 30s`
      );
      if (error) {throw error;}
      if (data) {created.push(data as unknown as Account);}
      successCount++;
    } catch (err) {
      // Continua com as próximas em vez de falhar a operação inteira
      logger.warn(`Failed to import account "${account.name}":`, err);
    }
  }
  if (created.length > 0) {
    await createInitialBalances(created, userId);
  }
  if (successCount === 0) {
    throw new Error('Nenhuma conta foi importada com sucesso');
  }
  logger.info(`Successfully imported ${successCount}/${accounts.length} accounts`);
};
