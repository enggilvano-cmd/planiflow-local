import { addMonths, format } from "date-fns";
import type { Account, AppTransaction } from "@/types";
import { logger } from "@/lib/logger";
import { toUserTimezone, getTodayInUserTimezone } from "@/lib/timezone";

/**
 * Helper para criar uma data de fallback (1970) quando o parse falha.
 */
function createFallbackDate(invalidInput?: unknown): Date {
  logger.warn(
    "createDateFromString não conseguiu parsear:",
    invalidInput,
    ". Usando data de fallback (1970)."
  );
  return new Date(0); // Retorna "1 Jan 1970"
}

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})/;

/**
 * Converte uma data de calendário para "YYYY-MM-DD" no horário LOCAL.
 *
 * Use no lugar de `date.toISOString().split('T')[0]`, que converte para UTC:
 * no Brasil (UTC-3), depois das 21h isso grava o dia seguinte.
 * Strings já no formato "YYYY-MM-DD..." são devolvidas sem conversão.
 */
export function toLocalDateString(input: Date | string): string {
  if (typeof input === "string") {
    const m = input.match(DATE_ONLY_RE);
    if (m) {return `${m[1]}-${m[2]}-${m[3]}`;}
    input = new Date(input);
  }
  const y = input.getFullYear();
  const mo = String(input.getMonth() + 1).padStart(2, "0");
  const d = String(input.getDate()).padStart(2, "0");
  return `${y}-${mo}-${d}`;
}

/**
 * Lê "YYYY-MM-DD" como meia-noite LOCAL.
 *
 * `new Date("2026-03-10")` é interpretado como UTC e, no Brasil,
 * `.getDate()` devolve 9. Use esta função para datas de calendário.
 */
export function parseLocalDate(value: string | Date): Date {
  if (value instanceof Date) {return value;}
  const m = value.match(DATE_ONLY_RE);
  // Só "YYYY-MM-DD" puro; timestamps completos (com hora) seguem o parse normal
  if (!m || value.length > 10) {return new Date(value);}
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

const INVOICE_MONTHS_BACK = 12;
const INVOICE_MONTHS_FORWARD = 12;

/**
 * Gera as opções do seletor de mês da fatura (YYYY-MM), do mais antigo ao mais recente.
 * O mês já selecionado é sempre incluído, mesmo fora da janela, para não aparecer em branco.
 */
export function getInvoiceMonthOptions(
  selectedMonth?: string,
  baseDate: Date = new Date()
): { value: string; label: string }[] {
  const toOption = (date: Date) => {
    const label = date.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
    return {
      value: format(date, "yyyy-MM"),
      label: label.charAt(0).toUpperCase() + label.slice(1),
    };
  };

  const options = [];
  for (let i = -INVOICE_MONTHS_BACK; i <= INVOICE_MONTHS_FORWARD; i++) {
    options.push(toOption(new Date(baseDate.getFullYear(), baseDate.getMonth() + i, 1)));
  }

  if (
    selectedMonth &&
    /^\d{4}-\d{2}$/.test(selectedMonth) &&
    !options.some((option) => option.value === selectedMonth)
  ) {
    const [year, month] = selectedMonth.split("-").map(Number);
    options.push(toOption(new Date(year, month - 1, 1)));
    options.sort((a, b) => a.value.localeCompare(b.value));
  }

  return options;
}

/**
 * Calcula o mês de fatura (YYYY-MM) baseado na DATA DA COMPRA, DIA DE FECHAMENTO e DIA DE VENCIMENTO.
 * ✅ BUGFIX: Agora usa timezone do usuário corretamente
 * ✅ BUGFIX: O mês da fatura é o mês de VENCIMENTO
 * 
 * Regra: O mês da fatura identifica quando a fatura VENCE.
 * 
 * Exemplo: Fechamento dia 25, Vencimento dia 5
 * - Compra em 20/01 → Fecha em 25/01 → Vence em 05/02 → Mês da fatura = "2025-02"
 * - Compra em 26/01 → Fecha em 25/02 → Vence em 05/03 → Mês da fatura = "2025-03"
 * 
 * Exemplo: Fechamento dia 10, Vencimento dia 15
 * - Compra em 05/01 → Fecha em 10/01 → Vence em 15/01 → Mês da fatura = "2025-01"
 * - Compra em 12/01 → Fecha em 10/02 → Vence em 15/02 → Mês da fatura = "2025-02"
 */
export function calculateInvoiceMonthByDue(
  transactionDate: Date,
  closingDate: number,
  dueDate: number = 10
): string {
  // ✅ BUGFIX: Converte para timezone do usuário
  const txDate = toUserTimezone(transactionDate);

  const txDay = txDate.getDate();
  const txMonth = txDate.getMonth();
  const txYear = txDate.getFullYear();

  // Determina quando a fatura FECHA
  let closingMonth: number;
  let closingYear: number;

  if (txDay <= closingDate) {
    // Transação no período atual - fecha no mês corrente
    closingMonth = txMonth;
    closingYear = txYear;
  } else {
    // Transação após o fechamento - vai para o próximo ciclo
    closingMonth = txMonth + 1;
    closingYear = txYear;
    if (closingMonth > 11) {
      closingMonth = 0;
      closingYear++;
    }
  }

  // Determina o mês de VENCIMENTO (Invoice Month)
  // Se o dia de vencimento for menor que o dia de fechamento, 
  // significa que o vencimento é no mês seguinte ao fechamento.
  let dueMonth = closingMonth;
  let dueYear = closingYear;

  if (dueDate < closingDate) {
    dueMonth = closingMonth + 1;
    if (dueMonth > 11) {
      dueMonth = 0;
      dueYear++;
    }
  }

  // Retorna o mês de VENCIMENTO como identificador da fatura
  const result = `${dueYear}-${String(dueMonth + 1).padStart(2, '0')}`;

  return result;
}

/**
 * Mês da fatura de um lançamento de cartão.
 *
 * Usa o mês gravado no lançamento sempre que existir: o banco o mantém
 * (gatilho trg_set_transaction_invoice_month) e ele não muda quando o dia de
 * fechamento do cartão é alterado depois. Sem mês gravado, calcula pelo
 * fechamento atual.
 */
export function effectiveInvoiceMonth(
  t: { invoice_month?: string | null },
  transactionDate: Date,
  account: { closing_date?: number | null; due_date?: number | null }
): string {
  if (t.invoice_month) {return t.invoice_month;}
  return account.closing_date
    ? calculateInvoiceMonthByDue(transactionDate, account.closing_date, account.due_date || 1)
    : format(transactionDate, "yyyy-MM");
}

/**
 * Retorna a data de hoje como uma string no formato "YYYY-MM-DD".
 * ✅ BUGFIX P0: Agora usa o sistema de timezone robusto
 */
export function getTodayString(): string {
  return getTodayInUserTimezone();
}

/**
 * Adiciona um número de meses a uma data.
 */
export function addMonthsToDate(date: Date, months: number): Date {
  return addMonths(date, months);
}

/**
 * Cria um objeto Date a partir de qualquer input (string, nulo, etc),
 * garantindo que não haja problemas de fuso horário e NUNCA quebre.
 * BUG FIX: Agora usa o sistema de timezone robusto do timezone.ts
 */
export function createDateFromString(dateInput: unknown): Date {
  const dateString = String(dateInput || "").trim();
  if (dateString === "") {
    return createFallbackDate(dateInput);
  }

  // Trata Date object diretamente
  if (dateInput instanceof Date && !isNaN(dateInput.getTime())) {
    // BUG FIX: Converte para o timezone do usuário
    return toUserTimezone(dateInput);
  }

  // Tenta ISO 8601
  if (dateString.includes("T") || dateString.includes("Z")) {
    const d = new Date(dateString);
    if (!isNaN(d.getTime())) {
      // BUG FIX: Converte para o timezone do usuário
      return toUserTimezone(d);
    }
  }

  // Tenta YYYY-MM-DD - usa o sistema de timezone
  try {
    const match = dateString.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
      const [_, year, month, day] = match.map(Number);
      if (year && month && day) {
        // BUG FIX: Cria Date no timezone do usuário
        const d = new Date(year, month - 1, day, 0, 0, 0, 0);
        if (!isNaN(d.getTime())) {
          return toUserTimezone(d);
        }
      }
    }
  } catch (e) { /* ignora */ }

  // Fallback final
  const d = new Date(dateString);
  if (!isNaN(d.getTime())) {
    // BUG FIX: Converte para o timezone do usuário
    return toUserTimezone(d);
  }

  return createFallbackDate(dateInput);
}

/**
 * Normalize transaction date to Date object
 * Use this helper to ensure consistent date handling across the app
 */
export function normalizeTransactionDate<T extends { date: string | Date }>(
  transaction: T
): T & { date: Date } {
  return {
    ...transaction,
    date: createDateFromString(transaction.date)
  };
}

/**
 * Normalize array of transactions dates
 * Convenience function for bulk normalization
 */
export function normalizeTransactionDates<T extends { date: string | Date }>(
  transactions: T[]
): Array<T & { date: Date }> {
  return transactions.map(normalizeTransactionDate);
}

/** Reais arredondados em centavos, sem resíduo de soma nem zero negativo ("-R$ 0,00"). */
export function roundReais(value: number): number {
  return Math.round(value * 100) / 100 + 0;
}

/**
 * Calcula os valores da fatura atual e da próxima fatura
 * com base nas transações e datas do cartão.
 * ✅ BUGFIX P0: Agora usa timezone do usuário corretamente
 * @param monthOffset - Offset de meses (0 = atual, 1 = próximo, -1 = anterior)
 */
export function calculateBillDetails(
  transactions: AppTransaction[],
  account: Account,
  monthOffset: number = 0
) {
  // Retorna vazio se a conta não for de crédito
  if (!account.closing_date || !account.due_date) {
    return {
      currentBillAmount: 0,
      nextBillAmount: 0,
      totalBalance: 0,
      availableLimit: 0,
      paymentTransactions: [],
    };
  }
  
  // ✅ BUGFIX P0: Usar timezone do usuário
  const today = toUserTimezone(new Date());
  const closingDate = account.closing_date || 1; 

  // Aplica o offset de meses à data de referência
  const referenceDate = addMonths(today, monthOffset);
  
  // ✅ BUGFIX P0: Usar timezone do usuário para normalização
  const todayNormalized = toUserTimezone(referenceDate);

  // --- Lógica de data usando timezone do usuário ---
  // A navegação por meses SEMPRE mostra as faturas que FECHAM naquele mês
  // Não importa se o usuário está vendo o mês atual ou navegando
  
  // ✅ BUGFIX: Ajusta o dia de fechamento se não existir no mês (ex: 30/fev → 28/fev)
  // Cria a data e verifica se o mês mudou (overflow)
  let currentBillEnd = new Date(
    todayNormalized.getFullYear(),
    todayNormalized.getMonth(),
    closingDate, 12, 0, 0
  );
  
  // Se o mês mudou (ex: tentou criar 30/fev e virou março), usa o último dia do mês correto
  if (currentBillEnd.getMonth() !== todayNormalized.getMonth()) {
    currentBillEnd = new Date(
      todayNormalized.getFullYear(),
      todayNormalized.getMonth() + 1,
      0, 12, 0, 0  // Dia 0 = último dia do mês anterior
    );
  }

  const nextBillStart = new Date(currentBillEnd.getTime() + 24 * 60 * 60 * 1000);
  
  // ✅ BUGFIX: Determina o mês da próxima fatura corretamente
  // Se nextBillStart já está no próximo mês (ex: fechou dia 30, start dia 1), usa o mês atual do start
  // Se nextBillStart ainda está no mesmo mês (ex: fechou dia 25, start dia 26), avança um mês
  const nextBillMonth = nextBillStart.getMonth() === currentBillEnd.getMonth()
    ? nextBillStart.getMonth() + 1
    : nextBillStart.getMonth();

  // ✅ BUGFIX: Mesmo ajuste para a próxima fatura
  let nextBillEnd = new Date(
    nextBillStart.getFullYear(),
    nextBillMonth,
    closingDate, 12, 0, 0
  );
  
  // Calcula qual seria o mês correto antes do ajuste
  const expectedNextMonth = nextBillMonth > 11 ? 0 : nextBillMonth;
  if (nextBillEnd.getMonth() !== expectedNextMonth) {
    nextBillEnd = new Date(
      nextBillStart.getFullYear(),
      expectedNextMonth + 1,
      0, 12, 0, 0  // Dia 0 = último dia do mês anterior
    );
  }

  // Calcula o mês da fatura (VENCIMENTO) baseado na data de FECHAMENTO
  // Se due_date < closing_date, o vencimento é no mês seguinte ao fechamento
  let currentInvoiceDate = new Date(currentBillEnd);
  if (account.due_date && account.due_date < closingDate) {
     currentInvoiceDate = addMonths(currentInvoiceDate, 1);
  }
  const currentInvoiceMonth = format(currentInvoiceDate, "yyyy-MM");

  let nextInvoiceDate = new Date(nextBillEnd);
  if (account.due_date && account.due_date < closingDate) {
     nextInvoiceDate = addMonths(nextInvoiceDate, 1);
  }
  const nextInvoiceMonth = format(nextInvoiceDate, "yyyy-MM");

  // --- INÍCIO DA CORREÇÃO (Saldo Credor e Saldo Parcial) ---
  let currentBillAmount = 0;
  let nextBillAmount = 0;
  let newTotalBalance = 0; // Saldo devedor total (limite utilizado)
  const paymentTransactions: AppTransaction[] = []; // <-- ADICIONADO

  for (const t of transactions) {
    const tDate = t.date; // t.date agora é um Objeto Date
    
    if (!tDate || isNaN(tDate.getTime())) {
      logger.warn('Transação com data inválida:', t.id, t.description);
      continue; // Pula datas inválidas
    }

    // 1. Calcula o Saldo Total (Limite Utilizado)
    // Soma despesas (aumenta dívida) e subtrai pagamentos (diminui dívida)
    // APENAS transações concluídas são contabilizadas
    if (t.status === 'completed') {
      if (t.type === 'expense') {
        newTotalBalance += Math.abs(t.amount);
      } else if (t.type === 'income') {
        newTotalBalance -= Math.abs(t.amount); // Subtrai pagamentos
      }
    }

    // 2. Calcula o Saldo da Fatura Atual (currentBillAmount)
    // Mês gravado no lançamento; sem ele, calculado pelo fechamento atual
    const txInvoiceMonth = effectiveInvoiceMonth(t, tDate, account);
    const belongsToCurrentBill = txInvoiceMonth === currentInvoiceMonth;

    if (belongsToCurrentBill) {
      // APENAS transações concluídas são contabilizadas na fatura
      if (t.status === 'completed') {
        if (t.type === 'expense') {
          currentBillAmount += Math.abs(t.amount);
        } else if (t.type === 'income') {
          currentBillAmount -= Math.abs(t.amount);
          paymentTransactions.push(t);
        }
      }
    }
    // 3. Calcula a Próxima Fatura (nextBillAmount)
    else {
      const belongsToNextBill = txInvoiceMonth === nextInvoiceMonth;
      // APENAS transações concluídas são contabilizadas na próxima fatura
      if (belongsToNextBill && t.status === 'completed') {
        if (t.type === 'expense') {
          nextBillAmount += Math.abs(t.amount);
        } else if (t.type === 'income') {
          nextBillAmount -= Math.abs(t.amount);
        }
      }
    }
  }

  // 4. Usa os novos valores calculados
  const totalBalance = roundReais(newTotalBalance); // Saldo devedor total (correto)
  // Limite disponível em CENTAVOS (credit_limit e totalBalance em reais)
  const availableLimit = Math.round(((account.credit_limit ?? 0) - totalBalance) * 100);
  // --- FIM DA CORREÇÃO ---

  return {
    currentBillAmount: roundReais(currentBillAmount), // Agora pode ser negativo (crédito)
    nextBillAmount: roundReais(nextBillAmount),    // Próxima Fatura (apenas despesas)
    totalBalance,      // Limite Utilizado (saldo devedor total)
    availableLimit,    // Limite Disponível
    paymentTransactions, // <-- ADICIONADO
    currentInvoiceMonth, // <-- ADICIONADO: mês (YYYY-MM) da fatura atual
    nextInvoiceMonth,    // <-- ADICIONADO: mês (YYYY-MM) da próxima fatura
  };
}

/**
 * Verifica se uma data está dentro de um intervalo (inclusivo).
 */
export function isDateInRange(date: Date, start: Date, end: Date): boolean {
  return date >= start && date <= end;
}

/**
 * Retorna o intervalo de datas para um mês específico.
 * @param year O ano.
 * @param month O mês (1-12).
 */
export function getMonthDateRange(year: number, month: number): { start: Date, end: Date } {
  const start = new Date(year, month - 1, 1);
  const end = new Date(year, month, 0);
  return { start, end };
}
