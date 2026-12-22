/**
 * Regressão (item 4): cópias temporárias (`temp-…`) não podem ficar para
 * sempre no IndexedDB ao lado da versão real.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { offlineDatabase } from '@/lib/offlineDatabase';

type Rec = { id: string; created_at?: string };

/** IndexedDB mínimo em memória: transaction/objectStore/getAll/delete/oncomplete */
function fakeDb(stores: Record<string, Rec[]>) {
  const data = Object.fromEntries(Object.entries(stores).map(([k, v]) => [k, new Map(v.map((r) => [r.id, r]))]));
  const db = {
    data,
    transaction(names: string[]) {
      const tx: { oncomplete?: () => void; onerror?: () => void; error: null; objectStore: (n: string) => unknown } = {
        error: null,
        objectStore(name: string) {
          const store = data[name];
          return {
            getAll() {
              const req: { result?: Rec[]; onsuccess?: () => void } = {};
              queueMicrotask(() => { req.result = [...store.values()]; req.onsuccess?.(); });
              return req;
            },
            delete(id: string) { store.delete(id); return {}; },
          };
        },
      };
      void names;
      setTimeout(() => tx.oncomplete?.(), 0);
      return tx;
    },
  };
  return db;
}

const NOW = Date.now();
const OLD = NOW - 10 * 60 * 1000; // 10 min
const RECENT = NOW - 30 * 1000;   // 30 s
const MIN_AGE = 2 * 60 * 1000;

describe('offlineDatabase.purgeTempRecords', () => {
  let db: ReturnType<typeof fakeDb>;
  beforeEach(() => {
    db = fakeDb({
      transactions: [
        { id: `temp-${OLD}` },                       // órfã antiga -> remove
        { id: `temp-tx-${OLD}` },                    // formato do saldo inicial -> remove
        { id: `temp-${RECENT}` },                    // recente -> mantém (pode estar entrando na fila)
        { id: `temp-${OLD + 1}` },                   // criação ainda na fila -> mantém
        { id: 'temp-sem-data', created_at: new Date(OLD).toISOString() }, // pela created_at -> remove
        { id: '7b1d6a2e-0000-4000-8000-000000000001' }, // real -> nunca remove
      ],
      accounts: [{ id: `temp-${OLD + 2}` }, { id: 'acc-real' }],
      categories: [{ id: `temp-${OLD + 3}` }],
      'operations-queue': [],
      metadata: [],
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (offlineDatabase as any).db = db;
  });

  it('remove órfãs antigas das 3 stores e preserva recentes, pendentes e reais', async () => {
    const removed = await offlineDatabase.purgeTempRecords(new Set([`temp-${OLD + 1}`]), MIN_AGE);

    expect(removed.sort()).toEqual([
      `temp-${OLD + 2}`, `temp-${OLD + 3}`, `temp-${OLD}`, 'temp-sem-data', `temp-tx-${OLD}`,
    ].sort());
    expect([...db.data.transactions.keys()].sort()).toEqual([
      '7b1d6a2e-0000-4000-8000-000000000001', `temp-${OLD + 1}`, `temp-${RECENT}`,
    ].sort());
    expect([...db.data.accounts.keys()]).toEqual(['acc-real']);
    expect(db.data.categories.size).toBe(0);
  });

  it('deleteLocalRecord remove o ID de qualquer store', async () => {
    await offlineDatabase.deleteLocalRecord(`temp-${OLD + 2}`);
    expect(db.data.accounts.has(`temp-${OLD + 2}`)).toBe(false);
    expect(db.data.accounts.has('acc-real')).toBe(true);
  });
});
