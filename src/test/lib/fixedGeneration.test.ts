import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock do Supabase: devolve o "último filho" configurado e captura o insert
let lastChildDate: string | null = null;
// Meses já gerados (mais recente primeiro), quando o teste precisa dos valores
let recentRows: Record<string, unknown>[] | null = null;
let inserted: Record<string, unknown>[] = [];
let failInsertFor: string | null = null;

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: () => {
      const chain = {
        select: () => chain,
        eq: (_col: string, value: string) => { (chain as { parentId?: string }).parentId = value; return chain; },
        order: () => chain,
        limit: async () => ({ data: recentRows ?? (lastChildDate ? [{ date: lastChildDate }] : []), error: null }),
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

import { generateNext12Months, generateNext12MonthsForAll, seriesTemplate, type FixedParent, type RecentOccurrence } from '@/lib/fixedGeneration';

const parent = (over: Partial<FixedParent> = {}): FixedParent => ({
  id: 'p1', description: 'Aluguel', amount: -1000, date: '2026-01-31', type: 'expense',
  category_id: 'c1', account_id: 'a1', is_provision: false, ...over,
});

beforeEach(() => { lastChildDate = null; recentRows = null; inserted = []; failInsertFor = null; });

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

  describe('sem ocorrências (todas excluídas em Lançamentos)', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2027, 5, 20)); });
    afterEach(() => { vi.useRealTimers(); });

    it('série antiga recomeça no mês atual, sem recriar meses passados', async () => {
      await generateNext12Months(parent({ date: '2027-01-10' }), 'u1');
      expect(inserted[0].date).toBe('2027-06-10');
      expect(inserted[11].date).toBe('2028-05-10');
    });

    it('série que começa no futuro não pula o primeiro mês', async () => {
      await generateNext12Months(parent({ date: '2027-08-10' }), 'u1');
      expect(inserted[0].date).toBe('2027-08-10');
    });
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

// Observação do usuário (24/12): editar "todas" não atualizava o modelo; ao gerar
// os próximos meses o valor antigo voltava (a geração copiava o principal).
describe('seriesTemplate: de onde copiar os próximos meses', () => {
  const occ = (date: string, amount: number, description = 'Aluguel', o: Partial<RecentOccurrence> = {}): RecentOccurrence =>
    ({ date, amount, description, category_id: 'c1', account_id: 'a1', ...o });

  it('edição de todas: os meses recentes mandam, não o principal', () => {
    const t = seriesTemplate(parent({ date: '2027-01-05' }), [occ('2027-03-10', -1200, 'Aluguel novo'), occ('2027-02-10', -1200, 'Aluguel novo')]);
    expect(t).toEqual({ description: 'Aluguel novo', amount: -1200, category_id: 'c1', account_id: 'a1', dayOfMonth: 10 });
  });

  it('exceção só no último mês (apenas esta) não se espalha', () => {
    const t = seriesTemplate(parent(), [occ('2027-03-05', -1500), occ('2027-02-05', -1000), occ('2027-01-05', -1000)]);
    expect(t.amount).toBe(-1000);
  });

  it('esta e as próximas a partir do penúltimo mês vale', () => {
    const t = seriesTemplate(parent(), [occ('2027-03-05', -1300), occ('2027-02-05', -1300), occ('2027-01-05', -1000)]);
    expect(t.amount).toBe(-1300);
  });

  it('empate: vale o mais recente; conta e categoria também acompanham', () => {
    const t = seriesTemplate(parent(), [occ('2027-02-05', -900, 'Aluguel', { account_id: 'a2', category_id: 'c9' }), occ('2027-01-05', -1000)]);
    expect(t).toMatchObject({ amount: -900, account_id: 'a2', category_id: 'c9' });
  });

  it('dia 31 cortado em meses curtos continua 31', () => {
    const t = seriesTemplate(parent({ date: '2026-01-31' }), [occ('2027-02-28', -1000), occ('2027-01-31', -1000), occ('2026-12-31', -1000)]);
    expect(t.dayOfMonth).toBe(31);
  });

  it('dia 31 com dois meses de 30 dias entre os 3 recentes continua 31', () => {
    const t = seriesTemplate(parent({ date: '2026-01-31' }), [occ('2027-06-30', -1000), occ('2027-05-31', -1000), occ('2027-04-30', -1000)]);
    expect(t.dayOfMonth).toBe(31);
  });

  it('série do dia 30 com fevereiro no meio continua 30', () => {
    const t = seriesTemplate(parent({ date: '2026-01-30' }), [occ('2027-03-30', -1000), occ('2027-02-28', -1000), occ('2027-01-30', -1000)]);
    expect(t.dayOfMonth).toBe(30);
  });

  it('um mês com a data ajustada sozinho não muda o dia da série', () => {
    const t = seriesTemplate(parent({ date: '2026-01-10' }), [occ('2027-03-12', -1000), occ('2027-02-10', -1000), occ('2027-01-10', -1000)]);
    expect(t.dayOfMonth).toBe(10);
  });

  it('sem meses gerados: usa o principal', () => {
    expect(seriesTemplate(parent({ date: '2026-11-10' }), [])).toEqual({ description: 'Aluguel', amount: -1000, category_id: 'c1', account_id: 'a1', dayOfMonth: 10 });
  });

  it('gerar depois de editar "todas" usa o valor, o nome e o dia novos', async () => {
    recentRows = [
      { date: '2027-03-10', description: 'Aluguel novo', amount: -1200, category_id: 'c1', account_id: 'a1' },
      { date: '2027-02-10', description: 'Aluguel novo', amount: -1200, category_id: 'c1', account_id: 'a1' },
    ];
    await generateNext12Months(parent({ date: '2027-01-05' }), 'u1');
    expect(inserted).toHaveLength(12);
    expect(inserted[0]).toMatchObject({ date: '2027-04-10', amount: -1200, description: 'Aluguel novo' });
    expect(inserted.every((r) => r.amount === -1200 && r.description === 'Aluguel novo')).toBe(true);
  });
});
