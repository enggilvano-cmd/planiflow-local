/**
 * Regressão (item 6): com usuário logado e sem perfil, o ProtectedRoute
 * devolvia `null` — tela em branco para sempre se a busca do perfil falhasse
 * (rede, app aberto offline, papéis ilegíveis, perfil inexistente).
 */
import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ProtectedRoute } from '@/components/ProtectedRoute';
import * as useAuthModule from '@/hooks/useAuth';

const mockUseAuth = vi.spyOn(useAuthModule, 'useAuth') as unknown as Mock;

const base = (over: Record<string, unknown>) => ({
  user: { id: 'u1' },
  session: {},
  profile: null,
  loading: false,
  profileStatus: 'idle',
  profileError: null,
  profileFromCache: false,
  retryProfile: vi.fn(async () => {}),
  signOut: vi.fn(),
  ...over,
});

const renderRoute = () =>
  render(
    <MemoryRouter>
      <ProtectedRoute>
        <div>Conteúdo protegido</div>
      </ProtectedRoute>
    </MemoryRouter>
  );

describe('ProtectedRoute — estados do perfil', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(['idle', 'loading'])('perfil %s: mostra carregamento (nunca tela vazia)', (status) => {
    mockUseAuth.mockReturnValue(base({ profileStatus: status }));
    const { container } = renderRoute();
    expect(screen.getByText(/Carregando seu perfil/i)).toBeInTheDocument();
    expect(container).not.toBeEmptyDOMElement();
  });

  it('falha ao carregar: mostra erro com o detalhe, "Tentar novamente" e "Sair"', async () => {
    const auth = base({ profileStatus: 'error', profileError: 'Failed to fetch' });
    mockUseAuth.mockReturnValue(auth);
    renderRoute();

    expect(screen.getByRole('alert')).toHaveTextContent(/Não foi possível carregar seu perfil/i);
    expect(screen.getByText(/Failed to fetch/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Tentar novamente/i }));
    await waitFor(() => expect(auth.retryProfile).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: /Sair da conta/i }));
    expect(auth.signOut).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Conteúdo protegido')).not.toBeInTheDocument();
  });

  it('perfil inexistente: mensagem própria, com opção de tentar de novo e sair', () => {
    mockUseAuth.mockReturnValue(base({ profileStatus: 'missing' }));
    renderRoute();
    expect(screen.getByRole('alert')).toHaveTextContent(/Perfil não encontrado/i);
    expect(screen.getByRole('button', { name: /Tentar novamente/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Sair da conta/i })).toBeInTheDocument();
  });

  it('perfil carregado (inclusive do cache offline): mostra o conteúdo', () => {
    mockUseAuth.mockReturnValue(base({
      profileStatus: 'ready',
      profileFromCache: true,
      profile: { user_id: 'u1', role: 'user', is_active: true },
    }));
    renderRoute();
    expect(screen.getByText('Conteúdo protegido')).toBeInTheDocument();
  });
});
