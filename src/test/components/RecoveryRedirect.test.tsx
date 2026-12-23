import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';

let authCallback: ((event: string) => void) | null = null;
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: { onAuthStateChange: (cb: (event: string) => void) => { authCallback = cb; return { data: { subscription: { unsubscribe: vi.fn() } } }; } } },
}));
const recovery = { isRecovery: false, error: null as string | null };
vi.mock('@/lib/auth/passwordRecovery', () => ({ initialRecoveryLink: () => recovery }));

import { RecoveryRedirect } from '@/components/auth/RecoveryRedirect';

function Where() {
  const l = useLocation();
  return <div data-testid="where">{l.pathname + l.search}</div>;
}
const renderAt = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <RecoveryRedirect />
    <Routes><Route path="*" element={<Where />} /></Routes>
  </MemoryRouter>
);

describe('RecoveryRedirect', () => {
  beforeEach(() => { recovery.isRecovery = false; authCallback = null; });

  it('link de recuperação aberto na raiz vai para a tela de nova senha', () => {
    recovery.isRecovery = true;
    renderAt('/');
    expect(screen.getByTestId('where').textContent).toBe('/auth?mode=reset');
  });

  it('abertura normal não muda de página', () => {
    renderAt('/');
    expect(screen.getByTestId('where').textContent).toBe('/');
  });

  it('evento PASSWORD_RECOVERY fora de /auth também redireciona', async () => {
    renderAt('/');
    window.history.replaceState(null, '', '/');
    const { act } = await import('react');
    act(() => authCallback?.('PASSWORD_RECOVERY'));
    expect(screen.getByTestId('where').textContent).toBe('/auth?mode=reset');
  });
});
