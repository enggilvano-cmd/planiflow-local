import { getTodayString, toLocalDateString } from '@/lib/dateUtils';

/**
 * Manual da marca: "Branco já aconteceu. Dourado está previsto."
 * Lançamento pendente com data de hoje em diante está previsto (dourado);
 * pendente com data passada está atrasado (cor de atenção, nunca dourado).
 */
export type PendingState = 'upcoming' | 'overdue';

export function pendingState(
  status: string | null | undefined,
  date: string | Date | null | undefined,
  today: string = getTodayString(),
): PendingState | null {
  if (status !== 'pending' || !date) {return null;}
  return toLocalDateString(date) < today ? 'overdue' : 'upcoming';
}

/** Selo de algo previsto: fundo dourado com texto escuro (9,6:1). Dourado nunca vai como texto em fundo claro. */
export const FORECAST_BADGE = 'border-transparent bg-forecast text-forecast-foreground hover:bg-forecast/90';

/** Selo de atenção (atrasado, fatura fechada a pagar): marrom #8A5300 / #F2B880 no escuro. */
export const ATTENTION_BADGE = 'border-transparent bg-warning text-warning-foreground hover:bg-warning/90';
