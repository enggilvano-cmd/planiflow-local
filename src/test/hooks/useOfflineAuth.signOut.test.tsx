/**
 * Logout x alterações feitas offline ainda não enviadas.
 * Antes: o logout apagava a fila sem aviso (lançamentos offline sumiam) e, sem
 * rede, nem deslogava de verdade (a sessão continuava salva) e ainda deixava um
 * 'logout' na fila que, na volta da rede, deslogava e apagava tudo de novo.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const queueOps: { type: string }[] = [];
const enqueue = vi.fn();
vi.mock('@/lib/offlineQueue', () => ({
  offlineQueue: { getAll: vi.fn(async () => [...queueOps]), enqueue: (...a: unknown[]) => enqueue(...a) },
}));
const clearAll = vi.fn(async () => {});
vi.mock('@/lib/offlineDatabase', () => ({ offlineDatabase: { clearAll: () => clearAll() } }));
const syncAll = vi.fn(async () => {});
vi.mock('@/lib/offlineSync', () => ({ offlineSync: { syncAll: () => syncAll() } }));
let online = true;
vi.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => online }));
const authSignOut = vi.fn(async () => ({ error: null }));
// Objeto estável: um user novo a cada render faria o efeito de cache re-renderizar sem fim
const authValue = { user: { id: 'u1' }, loading: false, signOut: () => authSignOut() };
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => authValue }));

const { useOfflineAuth } = await import('@/hooks/useOfflineAuth');

beforeEach(() => {
  vi.clearAllMocks();
  queueOps.length = 0;
  online = true;
  localStorage.clear();
});

const signOut = async (opts?: { discardPending?: boolean }) => {
  const { result } = renderHook(() => useOfflineAuth());
  let out: Awaited<ReturnType<typeof result.current.signOut>> | undefined;
  await act(async () => { out = await result.current.signOut(opts); });
  return out!;
};

describe('logout seguro', () => {
  it('sem pendências: sai normalmente', async () => {
    const out = await signOut();
    expect(out.blocked).toBeUndefined();
    expect(clearAll).toHaveBeenCalled();
    expect(authSignOut).toHaveBeenCalled();
  });

  it('online com pendências: sincroniza antes e sai se zerou', async () => {
    queueOps.push({ type: 'add_transaction' });
    syncAll.mockImplementationOnce(async () => { queueOps.length = 0; });
    const out = await signOut();
    expect(syncAll).toHaveBeenCalled();
    expect(out.blocked).toBeUndefined();
    expect(authSignOut).toHaveBeenCalled();
  });

  it('pendências que não sincronizaram: NÃO sai nem apaga nada', async () => {
    queueOps.push({ type: 'add_transaction' }, { type: 'edit' });
    const out = await signOut();
    expect(out).toEqual({ error: null, blocked: true, pendingCount: 2 });
    expect(clearAll).not.toHaveBeenCalled();
    expect(authSignOut).not.toHaveBeenCalled();
  });

  it('offline com pendências: bloqueia sem tentar sincronizar', async () => {
    online = false;
    queueOps.push({ type: 'add_transaction' });
    const out = await signOut();
    expect(out.blocked).toBe(true);
    expect(syncAll).not.toHaveBeenCalled();
  });

  it('"Sair e descartar": sai mesmo com pendências', async () => {
    queueOps.push({ type: 'add_transaction' });
    const out = await signOut({ discardPending: true });
    expect(out.blocked).toBeUndefined();
    expect(clearAll).toHaveBeenCalled();
  });

  it('offline: remove a sessão salva e não enfileira logout', async () => {
    online = false;
    localStorage.setItem('sb-supabase-auth-token', '{"access_token":"x"}');
    localStorage.setItem('outra-chave', '1');
    const assign = vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, href: '' } as Location);
    await signOut();
    expect(localStorage.getItem('sb-supabase-auth-token')).toBeNull();
    expect(localStorage.getItem('outra-chave')).toBe('1');
    expect(enqueue).not.toHaveBeenCalled();
    expect(authSignOut).not.toHaveBeenCalled();
    assign.mockRestore();
  });

  it('marcador logout antigo na fila não conta como pendência', async () => {
    queueOps.push({ type: 'logout' });
    const out = await signOut();
    expect(out.blocked).toBeUndefined();
  });
});
