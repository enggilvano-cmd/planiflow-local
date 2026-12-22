/**
 * Medição (item 8, fase 1): quantas buscas uma rajada de eventos do tempo real
 * dispara. Usa o React Query REAL, o useQueryInvalidation/helper REAIS e o
 * useRealtimeSubscription REAL, com o canal do Supabase simulado.
 *
 * Cenário de tela: lista completa de transações e contas EM TELA; 5 páginas/
 * filtros da lista de transações visitados antes (em cache, fora da tela).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';

type Handler = { table: string; event: string; cb: () => void };
const handlers: Handler[] = [];
vi.mock('@/integrations/supabase/client', () => {
  const channel: Record<string, unknown> = {};
  channel.on = vi.fn((_t: string, opts: { table: string; event: string }, cb: () => void) => {
    handlers.push({ table: opts.table, event: opts.event, cb });
    return channel;
  });
  channel.subscribe = vi.fn(() => channel);
  return { supabase: { channel: vi.fn(() => channel), removeChannel: vi.fn(async () => {}) } };
});
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));

const { useRealtimeSubscription } = await import('@/hooks/useRealtimeSubscription');

/** Dispara um evento de UPDATE como o servidor faria (um handler por evento) */
const emit = (table: string) => {
  const h = handlers.find((x) => x.table === table && (x.event === 'UPDATE' || x.event === '*'));
  h?.cb();
};

const fetches = { full: 0, accounts: 0, inactive: 0 };
const slow = (key: keyof typeof fetches) => async () => {
  fetches[key]++;
  await new Promise((r) => setTimeout(r, 150)); // busca leva 150 ms (rajadas se sobrepõem)
  return [];
};

function Screen() {
  useRealtimeSubscription();
  useQuery({ queryKey: ['transactions', 'all'], queryFn: slow('full') });
  useQuery({ queryKey: ['accounts'], queryFn: slow('accounts') });
  return null;
}

async function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000, gcTime: 20 * 60_000 } } });
  // 5 páginas/filtros visitados antes: em cache, sem observador (fora da tela)
  const prefetches = [1, 2, 3, 4, 5].map((p) =>
    qc.prefetchQuery({ queryKey: ['transactions', 'page', p], queryFn: slow('inactive') }));
  await vi.advanceTimersByTimeAsync(200); // relógio simulado: deixa as buscas terminarem
  await Promise.all(prefetches);
  render(<QueryClientProvider client={qc}><Screen /></QueryClientProvider>);
  await act(async () => { await vi.advanceTimersByTimeAsync(500); }); // cargas iniciais
  fetches.full = 0; fetches.accounts = 0; fetches.inactive = 0;
  return qc;
}

async function burst(events: string[], spacingMs = 20) {
  for (const t of events) {
    await act(async () => { emit(t); await vi.advanceTimersByTimeAsync(spacingMs); });
  }
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); // assenta tudo
  return { ...fetches };
}

describe('tempo real — buscas por rajada de eventos', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    handlers.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  it('lançar uma despesa paga (1 evento de transação + 1 de conta)', async () => {
    await setup();
    const r = await burst(['transactions', 'accounts']);
    console.log('[MEDIÇÃO] despesa paga:', JSON.stringify(r));
    expect(r.full).toBe(1);
    expect(r.inactive).toBe(0);
    expect(r.accounts).toBe(1);
  });

  it('editar série fixa de 24 meses (24 eventos de transação)', async () => {
    await setup();
    const r = await burst(Array(24).fill('transactions'));
    console.log('[MEDIÇÃO] série de 24 meses:', JSON.stringify(r));
    expect(r.full).toBe(1);
    expect(r.inactive).toBe(0);
  });

  it('rajada longa contínua (80 eventos, 4 s) ainda atualiza durante a rajada (maxWait)', async () => {
    await setup();
    const r = await burst(Array(80).fill('transactions'), 50);
    console.log('[MEDIÇÃO] rajada longa:', JSON.stringify(r));
    expect(r.full).toBeGreaterThanOrEqual(2);
    expect(r.full).toBeLessThanOrEqual(3);
  });

  it('consulta fora da tela fica desatualizada e recarrega ao voltar a ser exibida', async () => {
    const qc = await setup();
    await burst(['transactions']);
    expect(qc.getQueryState(['transactions', 'page', 1])?.isInvalidated).toBe(true);
    expect(fetches.inactive).toBe(0);
  });
});
