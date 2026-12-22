/**
 * Registro: tipo de operação da fila offline -> handler que a sincroniza.
 * Tipo sem handler falha e fica na fila (nunca é descartado em silêncio).
 */
import type { SyncHandler } from '../syncShared';
import {
  syncAddFixedTransaction,
  syncCreditPayment,
  syncDelete,
  syncEdit,
  syncEditFixedSeries,
  syncTransaction,
  syncTransfer,
} from './transactions';
import {
  syncAddAccount,
  syncAddCategory,
  syncClearAllData,
  syncDeleteAccount,
  syncDeleteCategory,
  syncEditAccount,
  syncEditCategory,
  syncLogout,
} from './entities';
import { syncAddInstallments } from './installments';
import { syncImportAccounts, syncImportCategories, syncImportTransactions } from './imports';

export const SYNC_HANDLERS: Readonly<Record<string, SyncHandler>> = {
  transaction: syncTransaction,
  edit: syncEdit,
  edit_fixed_series: syncEditFixedSeries,
  delete: syncDelete,
  transfer: syncTransfer,
  credit_payment: syncCreditPayment,
  add_fixed_transaction: syncAddFixedTransaction,
  add_installments: syncAddInstallments,
  add_account: syncAddAccount,
  edit_account: syncEditAccount,
  delete_account: syncDeleteAccount,
  add_category: syncAddCategory,
  edit_category: syncEditCategory,
  delete_category: syncDeleteCategory,
  logout: syncLogout,
  import_transactions: syncImportTransactions,
  import_categories: syncImportCategories,
  import_accounts: syncImportAccounts,
  clear_all_data: syncClearAllData,
};
