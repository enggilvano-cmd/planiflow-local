import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { createRealtimeCoalescer } from '@/lib/realtimeCoalescer';
import { QueryInvalidationHelper } from '@/lib/queryInvalidationHelper';

describe('createRealtimeCoalescer', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('rajada dentro da janela vira um único flush com as tabelas tocadas', () => {
    const flush = vi.fn();
    const c = createRealtimeCoalescer(flush, { quietMs: 800, maxWaitMs: 3000 });
    for (let i = 0; i < 30; i++) {c.push('transactions');}
    c.push('categories');
    vi.advanceTimersByTime(799);
    expect(flush).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(flush).toHaveBeenCalledTimes(1);
    expect([...flush.mock.calls[0][0]].sort()).toEqual(['categories', 'transactions']);
  });

  it('rajada contínua respeita maxWait (atualiza durante a rajada)', () => {
    const flush = vi.fn();
    const c = createRealtimeCoalescer(flush, { quietMs: 800, maxWaitMs: 3000 });
    for (let t = 0; t < 3000; t += 100) { c.push('transactions'); vi.advanceTimersByTime(100); }
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it('cancel descarta pendentes (desmontagem/logout)', () => {
    const flush = vi.fn();
    const c = createRealtimeCoalescer(flush);
    c.push('accounts');
    c.cancel();
    vi.advanceTimersByTime(10_000);
    expect(flush).not.toHaveBeenCalled();
  });
});

describe('QueryInvalidationHelper — pedido durante recarga em andamento', () => {
  it('não é descartado: roda mais UMA vez ao final (vários pedidos = uma repetição)', async () => {
    const qc = new QueryClient();
    let release!: () => void;
    const spy = vi.spyOn(qc, 'invalidateQueries')
      .mockImplementationOnce(() => new Promise<void>((r) => { release = r; }))
      .mockResolvedValue(undefined);
    const refetchSpy = vi.spyOn(qc, 'refetchQueries');
    const helper = new QueryInvalidationHelper(qc);

    const first = helper.invalidate(['transactions'], { refetch: true });
    const second = helper.invalidate(['transactions'], { refetch: true }); // chegou durante a recarga
    const third = helper.invalidate(['transactions'], { refetch: true });
    expect(spy).toHaveBeenCalledTimes(1);

    release();
    await Promise.all([first, second, third]);
    expect(spy).toHaveBeenCalledTimes(2); // 1ª + uma repetição (antes: 2º e 3º eram descartados)
    expect(refetchSpy).not.toHaveBeenCalled(); // sem a busca dupla antiga
    expect(spy.mock.calls[0][0]).toMatchObject({ refetchType: 'active' });
  });
});
