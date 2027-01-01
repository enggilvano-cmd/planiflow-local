import { describe, it, expect } from 'vitest';
import { parseReais } from '@/lib/import/parseReais';

describe('parseReais', () => {
  it.each([
    [5000, 5000], [1234.56, 1234.56], [-1500, -1500], [0, 0], [0.1 + 0.2, 0.3],
    ['1.234,56', 1234.56], ['R$ 1.234,56', 1234.56], ['-R$\u00a01.234,56', -1234.56], ['R$ -10,5', -10.5],
    ['(1.500,00)', -1500], ['\u22121.500,00', -1500], ['1500.00', 1500], ['1500,00', 1500], ['1,234.56', 1234.56],
    ['1.500', 1500], ['1.234.567', 1234567], ['1.234.567,89', 1234567.89], ['12.5', 12.5], ['150', 150],
    ['', 0], ['  ', 0], [undefined, 0], [null, 0],
  ])('%j → %d', (input, expected) => {
    expect(parseReais(input)).toBe(expected);
  });

  it.each(['abc', '12abc', '-', ',', '1-2'])('texto que não é valor não vira número: %j', (input) => {
    expect(parseReais(input)).toBeNaN();
  });
});
