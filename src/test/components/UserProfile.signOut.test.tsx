/**
 * "Sair da Conta" no perfil: antes chamava a saída antiga (useAuth.signOut),
 * sem avisar sobre alterações offline não enviadas e sem limpar o aparelho.
 * Agora usa a mesma saída segura do menu do topo (useOfflineAuth + aviso).
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const offlineSignOut = vi.fn();
const legacySignOut = vi.fn();
const requestSignOut = vi.fn();
const safe = { requestSignOut, signOutDialog: <div>aviso de alterações não enviadas</div> };
const useSafeSignOut = vi.fn((_signOut: unknown) => safe);

const offlineAuth = { signOut: offlineSignOut };
vi.mock('@/hooks/useOfflineAuth', () => ({ useOfflineAuth: () => offlineAuth }));
vi.mock('@/components/auth/useSafeSignOut', () => ({ useSafeSignOut: (fn: unknown) => useSafeSignOut(fn) }));
const auth = {
    user: { id: 'u1', email: 'a@x' },
    profile: { id: 'p1', user_id: 'u1', email: 'a@x', full_name: 'Ana', role: 'user', is_active: true },
    signOut: legacySignOut,
    refreshProfile: vi.fn(),
};
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => auth }));
vi.mock('@/integrations/supabase/client', () => {
  const chain = { select: () => chain, eq: () => chain, order: () => chain, limit: () => Promise.resolve({ data: [], error: null }) };
  return {
    supabase: {
      from: () => chain,
      rpc: () => Promise.resolve({ data: null, error: null }),
      auth: { mfa: { listFactors: () => Promise.resolve({ data: { totp: [], all: [] }, error: null }) } },
    },
  };
});

import { UserProfile } from '@/components/settings/UserProfile';

describe('UserProfile: Sair da Conta', () => {
  it('usa a saída segura (aviso + limpeza do aparelho), não a antiga', async () => {
    render(<UserProfile />);
    expect(useSafeSignOut).toHaveBeenCalledWith(offlineSignOut);
    expect(screen.getByText('aviso de alterações não enviadas')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Sair da Conta' }));
    expect(requestSignOut).toHaveBeenCalledTimes(1);
    expect(legacySignOut).not.toHaveBeenCalled();
  });
});
