import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock do Supabase: devolve o "último filho" configurado e captura o insert
let lastChildDate: string | null = null;
let inserted: Record<string, unknown>[] = [];
let failInsertFor: string | null = null;

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: () => {
      const chain = {
        select: () => chain,
        eq: (_col: string, value: string) => { (chain as { parentId?: string }).parentId = value; return chain; },
        order: () => chain,
        limit: async () => ({ data: lastChildDate ? [{ date: lastChildDate }] : [], error: null }),
        insert: async (rows: Record<string, unknown>[]) => {
          if (failInsertFor && rows[0]?.parent_transaction_id === failInsertFor) {
            return { error: { message: 'falha simulada' } };
          }
          inserted.push(...rows);
          return { error: null };
        },
      };
      return chain;
    },
  },
}));

import { generateNext12Months, generateNext12MonthsForAll, type FixedParent } from '@/lib/fixedGeneration';

const parent = (over: Partial<FixedParent> = {}): FixedParent => ({
  id: 'p1', description: 'Aluguel', amount: -1000, date: '2026-01-31', type: 'expense',
  category_id: 'c1', account_id: 'a1', is_provision: false, ...over,
});

beforeEach(() => { lastChildDate = null; inserted = []; failInsertFor = null; });

describe('generateNext12Months', () => {
  it('gera 12 meses a partir do mês seguinte ao último filho', async () => {
    lastChildDate = '2026-12-05';
    const n = await generateNext12Months(parent({ date: '2026-01-05' }), 'u1');
    expect(n).toBe(12);
    expect(inserted.map((r) => r.date)).toEqual([
      '2027-01-05', '2027-02-05', '2027-03-05', '2027-04-05', '2027-05-05', '2027-06-05',
      '2027-07-05', '2027-08-05', '2027-09-05', '2027-10-05', '2027-11-05', '2027-12-05',
    ]);
  });

  it('sem filhos, começa no mês seguinte ao do próprio fixo', async () => {
    await generateNext12Months(parent({ date: '2026-11-10' }), 'u1');
    expect(inserted[0].date).toBe('2026-12-10');
    expect(inserted[11].date).toBe('2027-11-10');
  });

  it('dia 31 vira o último dia em meses curtos', async () => {
    lastChildDate = '2026-12-31';
    await generateNext12Months(parent({ date: '2026-01-31' }), 'u1');
    expect(inserted[1].date).toBe('2027-02-28');
    expect(inserted[3].date).toBe('2027-04-30');
    expect(inserted[11].date).toBe('2027-12-31');
  });

  it('marca filhos como o banco faz (is_fixed=true, provisão herdada, pendente)', async () => {
    await generateNext12Months(parent({ is_provision: true }), 'u1');
    for (const r of inserted) {
      expect(r).toMatchObject({ is_fixed: true, is_provision: true, status: 'pending', parent_transaction_id: 'p1', user_id: 'u1' });
    }
  });
});

describe('generateNext12MonthsForAll', () => {
  it('processa todos, ignora não sincronizados e continua após falhas', async () => {
    failInsertFor = 'p2';
    const progress: number[] = [];
    const summary = await generateNext12MonthsForAll(
      [parent({ id: 'p1' }), parent({ id: 'p2', description: 'Luz' }), parent({ id: 'temp-1' }), parent({ id: 'p3' })],
      'u1',
      (done) => progress.push(done),
    );
    expect(summary.generated).toBe(24);
    expect(summary.skipped).toBe(1);
    expect(summary.failed).toEqual([{ description: 'Luz', error: 'falha simulada' }]);
    expect(progress).toEqual([1, 2, 3, 4]);
  });
});
