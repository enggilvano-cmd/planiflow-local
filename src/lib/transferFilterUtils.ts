/**
 * Utilitários para filtrar corretamente transações de transferência
 * nas agregações de dashboard.
 * 
 * Problema: RPC get_transactions_totals ainda exclui transferências
 * Solução: Filtrar no client-side para contar corretamente
 */

export interface Transaction {
  id: string;
  type: 'income' | 'expense' | 'transfer';
  amount: number;
  linked_transaction_id?: string | null;
  to_account_id?: string | null;
  [key: string]: unknown;
}

/**
 * Verifica se uma transação é o espelho (mirror) de uma transferência.
 * Espelhos são transferências de entrada com linked_transaction_id.
 */
export const isTransferMirror = (transaction: Transaction): boolean => {
  return transaction.type === 'transfer' && !!transaction.linked_transaction_id;
};

/**
 * Verifica se uma transação é a saída de uma transferência.
 * Saídas são despesas com to_account_id.
 */
export const isTransferOutgoing = (transaction: Transaction): boolean => {
  return transaction.type === 'expense' && !!transaction.to_account_id;
};

/**
 * Pagamento de fatura: par vinculado de despesa (conta que paga) e receita
 * (cartão), sem ser do tipo 'transfer'. É movimentação entre contas.
 */
export const isBillPayment = (transaction: Pick<Transaction, 'type' | 'linked_transaction_id' | 'to_account_id'>): boolean =>
  transaction.type !== 'transfer' && !!transaction.linked_transaction_id && !transaction.to_account_id;

/**
 * Movimentação entre contas, fora de receitas/despesas em cards e gráficos
 * (mesma regra do servidor: get_dashboard_metrics / get_transactions_totals):
 *  - tipo 'transfer'
 *  - saída com to_account_id
 *  - qualquer lançamento vinculado: entrada de transferência e os dois lados
 *    do pagamento de fatura
 */
export const isTransferLike = (transaction: Pick<Transaction, 'type' | 'linked_transaction_id' | 'to_account_id'>): boolean =>
  transaction.type === 'transfer' || !!transaction.to_account_id || !!transaction.linked_transaction_id;

/**
 * Filtra transações para contar apenas aquelas que devem aparecer
 * em cálculos de receita/despesa (excluindo espelhos de transferência).
 */
export const filterForAggregation = (transactions: Transaction[]): Transaction[] => {
  return transactions.filter(t => !isTransferLike(t));
};

/**
 * Calcula totais de receita e despesa, excluindo corretamente os espelhos.
 */
export const calculateCorrectTotals = (transactions: Transaction[]) => {
  const filtered = filterForAggregation(transactions);
  
  let totalIncome = 0;
  let totalExpense = 0;

  filtered.forEach(t => {
    if (t.type === 'income') {
      totalIncome += t.amount;
    } else if (t.type === 'expense') {
      totalExpense += Math.abs(t.amount);
    }
  });

  return {
    totalIncome,
    totalExpense,
    balance: totalIncome - totalExpense,
  };
};
