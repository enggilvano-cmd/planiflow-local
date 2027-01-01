/**
 * Dia do vencimento a acertar na série depois de criada, ou null se a data
 * inicial já o representa. A criação recebe uma data real: 31 em fevereiro vira
 * dia 28, e sem o acerto a série inteira ficaria no dia 28.
 */
export function dayToAdjust(input: { date?: unknown; day_of_month?: unknown }): number | null {
  const day = Number(input.day_of_month);
  return day >= 1 && day <= 31 && day !== Number(String(input.date).slice(8, 10)) ? day : null;
}
