/**
 * Uso do limite dos cartões para o card "Limite utilizado" do Início.
 * Manual da marca: a cor de atenção é só para alertas. O valor fica na cor
 * normal do texto e só vira atenção perto do limite (>= 80%) e despesa/erro
 * acima dele, sempre acompanhado de palavra.
 */
export type CreditUsageLevel = 'ok' | 'near' | 'over';

export const CREDIT_NEAR_LIMIT = 0.8;

/**
 * @param used      soma das dívidas dos cartões (centavos, >= 0)
 * @param available limite disponível somado (centavos; negativo = acima do limite)
 */
export function creditUsage(used: number, available: number): { ratio: number | null; level: CreditUsageLevel } {
  if (used <= 0) {return { ratio: 0, level: 'ok' };}
  const total = used + available; // limite total (aprox.: créditos a favor somam ao disponível)
  if (available < 0 || total <= 0) {return { ratio: total > 0 ? used / total : null, level: 'over' };}
  const ratio = used / total;
  if (ratio >= 1) {return { ratio, level: 'over' };}
  if (ratio >= CREDIT_NEAR_LIMIT) {return { ratio, level: 'near' };}
  return { ratio, level: 'ok' };
}
