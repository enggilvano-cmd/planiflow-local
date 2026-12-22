/**
 * Regressão (item 6): estado do carregamento do perfil no AuthProvider.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import type { ReactNode } from 'react';

type Res = { data: unknown; error: { message: string } | null };
const responses: { profile: Res; roles: Res } = {
  profile: { data: null, error: null },
  roles: { data: [], error: null },
};
let authCallback: ((event: string, session: unknown) => void) | null = null;
const session = { user: { id: 'u1', email: 'a@x.com' } };

function chain(result: () => Res) {
  const c: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'neq', 'update', 'limit', 'upsert', 'insert']) {c[m] = vi.fn(() => c);}
  c.maybeSingle = vi.fn(async () => result());
  c.then = (resolve: (v: Res) => void) => resolve(result());
  return c;
}

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: {
      onAuthStateChange: vi.fn((cb) => { authCallback = cb; return { data: { subscription: { unsubscribe: vi.fn() } } }; }),
      getSession: vi.fn(async () => ({ data: { session } })),
      signOut: vi.fn(async () => ({ error: null })),
    },
    from: vi.fn((table: string) => chain(() =>
      table === 'profiles' ? responses.profile
        : table === 'user_roles' ? responses.roles
          : { data: [{ id: 'c' }], error: null })),
    rpc: vi.fn(async () => ({ data: null, error: null })),
  },
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/sentry', () => ({ setSentryUser: vi.fn(), trackUserAction: vi.fn(), setSentryContext: vi.fn() }));
vi.mock('@/lib/tabSync', () => ({ getTabSynchronizer: () => ({ subscribe: () => () => {}, broadcast: vi.fn() }) }));
vi.mock('@/lib/globalResourceManager', () => ({ globalResourceManager: { cleanupAll: vi.fn() } }));

// src/test/setup.ts simula useAuth globalmente; aqui queremos o módulo REAL
const { AuthProvider, useAuth } = await vi.importActual<typeof import('@/hooks/useAuth')>('@/hooks/useAuth');

const profileRow = { id: 'p1', user_id: 'u1', email: 'a@x.com', full_name: 'Ana', is_active: true, created_at: '', updated_at: '' };
const wrapper = ({ children }: { children: ReactNode }) => <AuthProvider>{children}</AuthProvider>;
const setOnline = (v: boolean) => Object.defineProperty(navigator, 'onLine', { configurable: true, value: v });

describe('useAuth — profileStatus', () => {
  beforeEach(() => {
    localStorage.clear();
    setOnline(true);
    responses.profile = { data: profileRow, error: null };
    responses.roles = { data: [{ role: 'admin' }], error: null };
  });

  it('sucesso: ready com o papel correto e grava o cache', async () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.profileStatus).toBe('ready'));
    expect(result.current.profile?.role).toBe('admin');
    expect(localStorage.getItem('planiflow:profile:u1')).toContain('"admin"');
  });

  it('perfil inexistente: missing', async () => {
    responses.profile = { data: null, error: null };
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.profileStatus).toBe('missing'));
  });

  it('falha de rede sem cache: error com a mensagem', async () => {
    responses.profile = { data: null, error: { message: 'TypeError: Failed to fetch' } };
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.profileStatus).toBe('error'));
    expect(result.current.profileError).toMatch(/Failed to fetch/);
    expect(result.current.profile).toBeNull();
  });

  it('app aberto offline com cache: usa o perfil do cache (antes: tela branca)', async () => {
    localStorage.setItem('planiflow:profile:u1', JSON.stringify({ savedAt: Date.now(), profile: { ...profileRow, role: 'trial' } }));
    setOnline(false);
    responses.profile = { data: null, error: { message: 'Failed to fetch' } };
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.profileStatus).toBe('ready'));
    expect(result.current.profileFromCache).toBe(true);
    expect(result.current.profile?.role).toBe('trial');
  });

  it('erro do SERVIDOR (online) não usa o cache: error', async () => {
    localStorage.setItem('planiflow:profile:u1', JSON.stringify({ savedAt: Date.now(), profile: profileRow }));
    responses.profile = { data: null, error: { message: 'permission denied for table profiles' } };
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.profileStatus).toBe('error'));
  });

  it('falha ao ler papéis: error (antes rebaixava para "user" em silêncio)', async () => {
    responses.roles = { data: null, error: { message: 'roles unavailable' } };
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.profileStatus).toBe('error'));
    expect(result.current.profile).toBeNull();
  });

  it('refresh em segundo plano que falha MANTÉM o perfil (não derruba a tela)', async () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.profileStatus).toBe('ready'));

    // Erro do servidor (não de rede): o cache offline não entra, então o teste
    // prova a regra do refresh em segundo plano e não o fallback do cache
    responses.profile = { data: null, error: { message: 'internal server error' } };
    await act(async () => { authCallback?.('TOKEN_REFRESHED', session); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    expect(result.current.profileStatus).toBe('ready');
    expect(result.current.profile?.user_id).toBe('u1');
  });

  it('"Tentar novamente" depois de erro: ready', async () => {
    responses.profile = { data: null, error: { message: 'Failed to fetch' } };
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.profileStatus).toBe('error'));

    responses.profile = { data: profileRow, error: null };
    await act(async () => { await result.current.retryProfile(); });
    expect(result.current.profileStatus).toBe('ready');
  });

  it('logout limpa o perfil e o cache local', async () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.profileStatus).toBe('ready'));
    await act(async () => { authCallback?.('SIGNED_OUT', null); });
    expect(result.current.profile).toBeNull();
    expect(result.current.profileStatus).toBe('idle');
    expect(localStorage.getItem('planiflow:profile:u1')).toBeNull();
  });
});
