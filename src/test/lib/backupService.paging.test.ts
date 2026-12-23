/**
 * O servidor devolve no máximo 1.000 linhas por consulta, sem erro. O backup
 * fazia uma consulta só e saía com 1.000 de 3.281 transações.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

type Res = { data: unknown; error: unknown; count?: number };
const results: Record<string, Res[]> = {};
const calls: { table: string; ops: [string, unknown[]][] }[] = [];
function builder(table: string) {
  const ops: [string, unknown[]][] = [];
  calls.push({ table, ops });
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'order', 'range', 'single', 'in']) {
    b[m] = (...args: unknown[]) => { ops.push([m, args]); return b; };
  }
  b.then = (resolve: (v: unknown) => void) => resolve(results[table]?.shift() ?? { data: [], error: null });
  return b;
}
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: { id: 'u1' } } }) },
    from: (t: string) => builder(t),
  },
}));

const { collectBackupData } = await import('@/lib/backup/backupService');

const rows = (n: number, offset = 0) => Array.from({ length: n }, (_, i) => ({ id: `t${offset + i}` }));

beforeEach(() => {
  for (const k of Object.keys(results)) {delete results[k];}
  calls.length = 0;
});

describe('collectBackupData', () => {
  it('busca TODAS as transações em páginas de 1.000 (ordem por id)', async () => {
    results.transactions = [
      { data: rows(1000), error: null },
      { data: rows(1000, 1000), error: null },
      { data: rows(1000, 2000), error: null },
      { data: rows(281, 3000), error: null },
    ];
    const backup = await collectBackupData();
    expect(backup.transactions).toHaveLength(3281);
    const txCalls = calls.filter((c) => c.table === 'transactions');
    expect(txCalls).toHaveLength(4);
    expect(txCalls[3].ops.find(([m]) => m === 'range')?.[1]).toEqual([3000, 3999]);
    expect(txCalls[0].ops.find(([m]) => m === 'order')?.[1]).toEqual(['id', { ascending: true }]);
  });

  it('exatamente 1.000: confere a página seguinte (vazia) antes de parar', async () => {
    results.transactions = [{ data: rows(1000), error: null }, { data: [], error: null }];
    const backup = await collectBackupData();
    expect(backup.transactions).toHaveLength(1000);
    expect(calls.filter((c) => c.table === 'transactions')).toHaveLength(2);
  });

  it('erro em qualquer página falha o backup (não gera arquivo parcial)', async () => {
    results.transactions = [{ data: rows(1000), error: null }, { data: null, error: { message: 'timeout' } }];
    await expect(collectBackupData()).rejects.toEqual({ message: 'timeout' });
  });

  it('perfil buscado por user_id (antes por id da linha: vinha vazio)', async () => {
    await collectBackupData();
    const profile = calls.find((c) => c.table === 'profiles');
    expect(profile?.ops.find(([m]) => m === 'eq')?.[1]).toEqual(['user_id', 'u1']);
  });
});
