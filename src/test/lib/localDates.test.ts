import { describe, it, expect } from 'vitest';
import { toLocalDateString, parseLocalDate } from '@/lib/dateUtils';

describe('datas de calendário locais (sem deslocamento de fuso)', () => {
  it('toLocalDateString mantém o dia local mesmo à noite', () => {
    // 21/12 às 22:30 local — em UTC já seria 22/12 no Brasil
    expect(toLocalDateString(new Date(2026, 11, 21, 22, 30))).toBe('2026-12-21');
    expect(toLocalDateString(new Date(2026, 0, 1, 0, 0))).toBe('2026-01-01');
  });

  it('toLocalDateString devolve strings YYYY-MM-DD sem conversão', () => {
    expect(toLocalDateString('2026-03-10')).toBe('2026-03-10');
    expect(toLocalDateString('2026-03-10T23:59:00')).toBe('2026-03-10');
  });

  it('parseLocalDate lê YYYY-MM-DD como meia-noite local', () => {
    const d = parseLocalDate('2026-03-10');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(2);
    expect(d.getDate()).toBe(10);
    expect(d.getHours()).toBe(0);
  });

  it('parseLocalDate aceita Date e devolve o mesmo objeto', () => {
    const d = new Date(2026, 5, 1);
    expect(parseLocalDate(d)).toBe(d);
  });

  it('ida e volta preserva a data', () => {
    for (const s of ['2026-01-31', '2026-02-28', '2028-02-29', '2026-12-31']) {
      expect(toLocalDateString(parseLocalDate(s))).toBe(s);
    }
  });
});
