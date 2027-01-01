const CENTS = 100;
const THOUSANDS_ONLY = /^\d{1,3}([.,]\d{3})+$/;

/** Separador decimal do texto, ou null se só houver separador de milhar. */
function findDecimalIndex(digits: string): number | null {
  const comma = digits.lastIndexOf(',');
  const dot = digits.lastIndexOf('.');
  const last = Math.max(comma, dot);
  if (last === -1) {return null;}
  const hasBoth = comma !== -1 && dot !== -1;
  if (hasBoth) {return last;}                                  // 1.234,56 ou 1,234.56
  const separators = digits.split(digits[last]).length - 1;
  if (separators > 1) {return null;}                           // 1.234.567
  const isBrThousands = dot !== -1 && THOUSANDS_ONLY.test(digits); // 1.500 = mil e quinhentos
  return isBrThousands ? null : last;
}

/**
 * Converte a célula de uma planilha em REAIS, com sinal e 2 casas.
 * Aceita número do Excel, "R$ 1.234,56", "1,234.56", "1500.00", "-1.500,00" e "(1.500,00)".
 * Vazio vira 0; texto que não é valor vira NaN (quem chama deve avisar, nunca gravar 0).
 */
export function parseReais(raw: unknown): number {
  if (raw === null || raw === undefined) {return 0;}
  if (typeof raw === 'number') {return Math.round(raw * CENTS) / CENTS;}

  const text = String(raw).replace(/R\$|\s/gi, '').replace(/\u2212/g, '-');
  if (text === '') {return 0;}

  const match = /^(-|\+|\()?([\d.,]*\d[\d.,]*)(-|\))?$/.exec(text);
  if (!match) {return NaN;}
  const [, prefix, digits, suffix] = match;
  const isNegative = prefix === '-' || prefix === '(' || suffix === '-';

  const decimal = findDecimalIndex(digits);
  const integerPart = (decimal === null ? digits : digits.slice(0, decimal)).replace(/[.,]/g, '');
  const decimalPart = decimal === null ? '' : digits.slice(decimal + 1);
  const value = Math.round(Number(`${integerPart || '0'}.${decimalPart || '0'}`) * CENTS) / CENTS;
  return isNegative && value !== 0 ? -value : value;
}
