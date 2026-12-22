/**
 * Agrupa eventos do tempo real numa única recarga.
 *
 * Antes, CADA evento (uma linha alterada) disparava invalidações imediatas e
 * outra rodada 500 ms depois. Uma operação em lote — editar uma série fixa de
 * 24 meses, importar, pagar fatura — gerava dezenas de recargas completas
 * seguidas, em cada aba/aparelho aberto.
 *
 * Agora: eventos dentro de `quietMs` são acumulados (debounce) e geram UMA
 * chamada a `flush` com o conjunto de tabelas tocadas. `maxWaitMs` garante que
 * uma rajada longa e contínua ainda atualize a tela periodicamente.
 */
export type RealtimeTable = 'transactions' | 'accounts' | 'categories';

export interface RealtimeCoalescer {
  push(table: RealtimeTable): void;
  /** Descarta eventos pendentes (desmontagem/logout) */
  cancel(): void;
}

export function createRealtimeCoalescer(
  flush: (tables: Set<RealtimeTable>) => void,
  { quietMs = 800, maxWaitMs = 3000 }: { quietMs?: number; maxWaitMs?: number } = {}
): RealtimeCoalescer {
  let tables = new Set<RealtimeTable>();
  let quietTimer: ReturnType<typeof setTimeout> | null = null;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimers = () => {
    if (quietTimer) {clearTimeout(quietTimer);}
    if (maxTimer) {clearTimeout(maxTimer);}
    quietTimer = null;
    maxTimer = null;
  };

  const run = () => {
    clearTimers();
    if (tables.size === 0) {return;}
    const batch = tables;
    tables = new Set();
    flush(batch);
  };

  return {
    push(table) {
      tables.add(table);
      if (quietTimer) {clearTimeout(quietTimer);}
      quietTimer = setTimeout(run, quietMs);
      if (!maxTimer) {maxTimer = setTimeout(run, maxWaitMs);}
    },
    cancel() {
      clearTimers();
      tables = new Set();
    },
  };
}
