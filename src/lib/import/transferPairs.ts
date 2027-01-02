/**
 * Pares de transferência e pagamentos de fatura numa planilha importada.
 * Regra única da importação com internet (useImportMutations) e da feita sem
 * internet (sync/handlers/imports).
 */
import type { ImportTransactionData } from '@/types';

export type DetectedTransferPair = {
  expense: ImportTransactionData;
  income: ImportTransactionData;
};

/**
 * Detecta pares de transferência no array de transações
 */
export function detectTransferPairs(
  transactions: ImportTransactionData[]
): { pairs: DetectedTransferPair[]; remaining: ImportTransactionData[] } {
  const pairs: DetectedTransferPair[] = [];
  const usedIndexes = new Set<number>();

  transactions.forEach((expenseData, expenseIndex) => {
    if (usedIndexes.has(expenseIndex)) {return;}

    const isTransferOutgoing = Boolean(expenseData.to_account_id) && 
                              (expenseData.type === 'transfer' || expenseData.type === 'expense');
    
    if (!isTransferOutgoing) {return;}

    // Procurar por INCOME correspondente
    const incomeIndex = transactions.findIndex((incomeData, index) => {
      if (usedIndexes.has(index) || index === expenseIndex) {return false;}
      if (incomeData.type !== 'income') {return false;}

      return (
        incomeData.account_id === expenseData.to_account_id &&
        incomeData.amount === expenseData.amount &&
        incomeData.date === expenseData.date &&
        !incomeData.to_account_id
      );
    });

    usedIndexes.add(expenseIndex);
    if (incomeIndex !== -1) {
      usedIndexes.add(incomeIndex);
    }
    
    pairs.push({ 
      expense: expenseData, 
      income: incomeIndex !== -1 ? transactions[incomeIndex] : {
        description: expenseData.description,
        amount: expenseData.amount,
        date: expenseData.date,
        type: 'income',
        account_id: expenseData.to_account_id!,
        status: expenseData.status,
        category: 'Transferência'
      } as ImportTransactionData
    });
  });

  const remaining = transactions.filter((_, index) => !usedIndexes.has(index));
  return { pairs, remaining };
}

/**
 * Transferência para cartão de crédito = pagamento de fatura. Gravada como o
 * app grava ao pagar (despesa na conta + receita vinculada no cartão): a fatura
 * só reconhece RECEITA no cartão como pagamento; uma transferência comum para o
 * cartão não baixava a fatura. A planilha exportada traz o pagamento como
 * "Transferência" com Conta Destino = cartão. Pendente segue como transferência
 * (o pagamento de fatura é sempre concluído).
 */
export function isBillPaymentPair(
  pair: { expense: Pick<ImportTransactionData, 'status'>; income: Pick<ImportTransactionData, 'account_id' | 'status'> },
  creditAccountIds: ReadonlySet<string>,
): boolean {
  return creditAccountIds.has(pair.income.account_id)
    && pair.expense.status !== 'pending' && pair.income.status !== 'pending';
}

/**
 * Mês da fatura que o pagamento quita. A planilha exportada o traz na linha de
 * entrada do cartão; numa linha digitada à mão ele pode vir na de saída. Sem
 * ele, o app deduz o mês pela data e o pagamento cai na fatura seguinte.
 */
export function billPaymentInvoiceMonth(
  pair: { expense: Pick<ImportTransactionData, 'invoice_month'>; income: Pick<ImportTransactionData, 'invoice_month'> },
): string | undefined {
  return pair.income.invoice_month || pair.expense.invoice_month || undefined;
}
