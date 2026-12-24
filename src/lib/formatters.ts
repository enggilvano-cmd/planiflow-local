import type { Account } from "@/types";
import { logger } from "@/lib/logger";

/** Exibido por formatCurrency quando o valor é ausente ou inválido */
export const INVALID_CURRENCY_PLACEHOLDER = '—';
let warnedInvalidCurrency = false;

/**
 * Mapeamento de moedas para locales padrão
 */
const CURRENCY_LOCALES: Record<string, string> = {
  'BRL': 'pt-BR',
  'USD': 'en-US', 
  'EUR': 'de-DE',
  'GBP': 'en-GB',
  'JPY': 'ja-JP',
  'ARS': 'es-AR',
  'MXN': 'es-MX',
};

/**
 * Símbolos de moedas para fallback
 */
const CURRENCY_SYMBOLS: Record<string, string> = {
  'BRL': 'R$',
  'USD': '$',
  'EUR': '€',
  'GBP': '£',
  'JPY': '¥',
  'ARS': '$',
  'MXN': '$',
};

/**
 * Formata um valor numérico (em centavos) para uma string de moeda.
 * @param valueInCents O valor em centavos.
 * @param currency Código da moeda (padrão: 'BRL').
 * @param locale Locale para formatação (padrão: automático baseado na moeda).
 * @returns A string formatada, ex: "R$ 1.234,56".
 */
export function formatCurrency(
  valueInCents: number, 
  currency: string = 'BRL', 
  locale?: string
): string {
  // Valor ausente/inválido: mostra "—" em vez de lançar. Esta função roda
  // DURANTE a renderização (158 chamadas no app): antes um único valor faltando
  // (ex.: campo vazio vindo do servidor) derrubava a página inteira no error
  // boundary. "—" e não "R$ 0,00", para não induzir a um valor errado.
  if (valueInCents === null || valueInCents === undefined ||
      typeof valueInCents !== 'number' || !Number.isFinite(valueInCents)) {
    // Uma vez por sessão: roda durante a renderização e, com o Sentry ativo,
    // logger.warn viraria uma mensagem por render
    if (!warnedInvalidCurrency) {
      warnedInvalidCurrency = true;
      logger.warn('formatCurrency: valor inválido (avisado uma vez por sessão)', typeof valueInCents);
    }
    return INVALID_CURRENCY_PLACEHOLDER;
  }
  
  // ✅ Arredondar para centavos inteiros antes de converter para reais
  const roundedCents = Math.round(valueInCents);
  const value = roundedCents / 100;
  const finalLocale = locale || CURRENCY_LOCALES[currency] || 'pt-BR';
  
  try {
    return new Intl.NumberFormat(finalLocale, {
      style: 'currency',
      currency: currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value);
  } catch (error) {
    // Fallback se a moeda não for suportada
    const symbol = CURRENCY_SYMBOLS[currency] || currency;
    return `${symbol} ${value.toFixed(2).replace('.', ',')}`;
  }
}

/**
 * Calcula o saldo disponível de uma conta, considerando o saldo principal e o limite.
 * Para cartões de crédito: limite - dívida atual (balance é negativo quando há dívida)
 * Para outras contas: saldo + limite (overdraft)
 * @param account O objeto da conta.
 * @returns O saldo disponível em centavos.
 */
export function getAvailableBalance(account: Account | undefined): number {
  if (!account) {return 0;}
  
  if (account.type === 'credit') {
    // Cartão de crédito: saldo negativo = dívida
    // Disponível = limite - dívida
    // balance e credit_limit em REAIS; resultado em CENTAVOS
    const debt = Math.abs(Math.min(account.balance, 0));
    return Math.round(((account.credit_limit ?? 0) - debt) * 100);
  }
  
  // Outras contas: saldo + limite (cheque especial); resultado em CENTAVOS
  return Math.round((account.balance + (account.credit_limit ?? 0)) * 100);
}

/**
 * Retorna a dívida de um cartão de crédito (sempre positivo).
 * @param account O objeto da conta.
 * @returns A dívida em REAIS (positivo) — mesma unidade de accounts.balance.
 */
export function getCreditCardDebt(account: Account | undefined): number {
  if (!account || account.type !== 'credit') {return 0;}
  // Se balance é negativo, retorna o valor absoluto (dívida)
  // Se balance é positivo, retorna 0 (tem crédito a favor)
  return Math.abs(Math.min(account.balance, 0));
}

/**
 * Verifica se o cartão tem crédito a favor do cliente.
 * @param account O objeto da conta.
 * @returns true se há crédito a favor (balance positivo).
 */
export function hasCreditInFavor(account: Account | undefined): boolean {
  if (!account || account.type !== 'credit') {return false;}
  return account.balance > 0;
}

/**
 * Formata um número (em reais) para o padrão brasileiro.
 * @param value O valor em reais.
 * @returns String formatada no padrão BR (vírgula como decimal, ponto como milhar).
 */
export function formatBRNumber(value: number): string {
  return new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

/**
 * Formata uma data para o padrão brasileiro.
 * @param date A data a ser formatada.
 * @param formatStr O formato desejado ('short' ou 'long').
 * @returns A data formatada.
 */
export function formatDate(date: Date | string, formatStr: 'short' | 'long' = 'short'): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  if (formatStr === 'short') {
    return new Intl.DateTimeFormat('pt-BR').format(d);
  }
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'long' }).format(d);
}

/**
 * Formata um número como porcentagem.
 * @param value O valor (ex: 0.5 para 50%).
 * @returns A string formatada.
 */
/**
 * Porcentagem já em pontos (0–100) com casas fixas e vírgula decimal:
 * 18.94 → "18,9%". Manual da marca: números no padrão brasileiro.
 */
export function formatPercentPoints(value: number, digits = 1): string {
  const safe = Number.isFinite(value) ? value : 0;
  return `${safe.toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`;
}

export function formatPercentage(value: number): string {
  return new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 2 }).format(value);
}