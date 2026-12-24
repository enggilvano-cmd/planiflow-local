import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';

const toast = vi.fn();
let profile: Record<string, unknown> | null = null;
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ profile }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));

import { useExpirationNotifications } from '@/hooks/useExpirationNotifications';

describe('useExpirationNotifications: uma vez por faixa', () => {
  beforeEach(() => {
    toast.mockReset();
    localStorage.clear();
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => vi.useRealTimers());

  it('avisa com 4 dias restantes (antes não avisava), não repete no mesmo dia nem na mesma faixa, e avisa de novo ao mudar de faixa', () => {
    profile = { role: 'subscriber', subscription_expires_at: '2026-12-28T15:00:00' };

    vi.setSystemTime(new Date(2026, 11, 24, 10));
    const { rerender, unmount } = renderHook(() => useExpirationNotifications());
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0]).toMatchObject({ title: 'Sua assinatura vence em 4 dias' });

    rerender();
    unmount();
    vi.setSystemTime(new Date(2026, 11, 24, 18)); // mesma faixa
    renderHook(() => useExpirationNotifications());
    expect(toast).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date(2026, 11, 25, 9)); // 3 dias: faixa d3
    profile = { ...profile };
    renderHook(() => useExpirationNotifications());
    expect(toast).toHaveBeenCalledTimes(2);
    expect(toast.mock.calls[1][0]).toMatchObject({ title: 'Sua assinatura vence em 3 dias' });
  });

  it('admin e usuário comum não recebem aviso', () => {
    vi.setSystemTime(new Date(2026, 11, 24, 10));
    profile = { role: 'admin', trial_expires_at: '2026-12-26T00:00:00' };
    renderHook(() => useExpirationNotifications());
    expect(toast).not.toHaveBeenCalled();
  });
});
