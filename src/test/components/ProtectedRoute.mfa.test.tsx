/**
 * Verificação em duas etapas: antes só a tela de login pedia o código; ao
 * recarregar a página, a sessão aberta só com a senha entrava direto no app.
 */
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Session } from '@supabase/supabase-js';
import * as useAuthModule from '@/hooks/useAuth';
import { mfaRequiredForSession } from '@/hooks/useMfaRequired';

vi.mock('@/components/TwoFactorVerify', () => ({
  TwoFactorVerify: () => <div>Tela do código de verificação</div>,
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: { mfa: { getAuthenticatorAssuranceLevel: vi.fn().mockResolvedValue({ data: null, error: null }) } } },
}));

import { ProtectedRoute } from '@/components/ProtectedRoute';

const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '');
const token = (aal?: string) => `${b64({ alg: 'HS256' })}.${b64(aal ? { sub: 'u1', aal } : { sub: 'u1' })}.assinatura`;
const session = (aal: string | undefined, factors: { status: string }[]) =>
  ({ access_token: token(aal), user: { id: 'u1', factors } }) as unknown as Session;

describe('mfaRequiredForSession', () => {
  it('exige o código quando há fator verificado e a sessão é só com a senha', () => {
    expect(mfaRequiredForSession(session('aal1', [{ status: 'verified' }]))).toBe(true);
    expect(mfaRequiredForSession(session(undefined, [{ status: 'verified' }]))).toBe(true);
  });
  it('libera com a segunda etapa feita, sem fator verificado ou sem sessão', () => {
    expect(mfaRequiredForSession(session('aal2', [{ status: 'verified' }]))).toBe(false);
    expect(mfaRequiredForSession(session('aal1', [{ status: 'unverified' }]))).toBe(false);
    expect(mfaRequiredForSession(session('aal1', []))).toBe(false);
    expect(mfaRequiredForSession(null)).toBe(false);
  });
});

const mockUseAuth = vi.spyOn(useAuthModule, 'useAuth') as unknown as Mock;
const authWith = (s: Session) => ({
  user: { id: 'u1' }, session: s, profile: { id: 'p1', user_id: 'u1', role: 'user', is_active: true },
  loading: false, profileStatus: 'ready', profileError: null, retryProfile: vi.fn(), signOut: vi.fn(),
  isAdmin: () => false, hasRole: () => true, isSubscriptionActive: () => true, getSubscriptionTimeRemaining: () => null,
});

describe('ProtectedRoute com verificação em duas etapas', () => {
  beforeEach(() => vi.clearAllMocks());

  it('depois de recarregar (sessão só com a senha) mostra a tela do código, não o app', () => {
    mockUseAuth.mockReturnValue(authWith(session('aal1', [{ status: 'verified' }])));
    render(<MemoryRouter><ProtectedRoute><div>Conteúdo do app</div></ProtectedRoute></MemoryRouter>);
    expect(screen.getByText('Tela do código de verificação')).toBeInTheDocument();
    expect(screen.queryByText('Conteúdo do app')).not.toBeInTheDocument();
  });

  it('com o código já informado (aal2) entra no app', () => {
    mockUseAuth.mockReturnValue(authWith(session('aal2', [{ status: 'verified' }])));
    render(<MemoryRouter><ProtectedRoute><div>Conteúdo do app</div></ProtectedRoute></MemoryRouter>);
    expect(screen.getByText('Conteúdo do app')).toBeInTheDocument();
  });

  it('quem não ativou a verificação entra normalmente', () => {
    mockUseAuth.mockReturnValue(authWith(session('aal1', [])));
    render(<MemoryRouter><ProtectedRoute><div>Conteúdo do app</div></ProtectedRoute></MemoryRouter>);
    expect(screen.getByText('Conteúdo do app')).toBeInTheDocument();
  });
});
