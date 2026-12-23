/**
 * Navegadores sem a API Notification (Safari do iPhone fora do app instalado,
 * navegadores embutidos do WhatsApp/Instagram): antes, o efeito do sino de
 * notificações lia `Notification.permission` direto e lançava ReferenceError,
 * derrubando o layout inteiro logo após o login.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import {
  canShowNotifications,
  getNotificationPermission,
  requestNotificationPermission,
  showSystemNotification,
  takeUnshownNotificationIds,
} from '@/lib/notifications';
import { isPushNotificationSupported, getPushNotificationPermission } from '@/lib/pushNotifications';

const original = Object.getOwnPropertyDescriptor(window, 'Notification');

function removeNotificationApi() {
  // @ts-expect-error simulando navegador sem a API
  delete window.Notification;
  Object.defineProperty(window, 'Notification', { value: undefined, configurable: true, writable: true });
}

function installNotificationApi(permission: NotificationPermission, ctor?: () => void) {
  const Fake = vi.fn(function (this: unknown) { ctor?.(); }) as unknown as typeof Notification;
  Object.assign(Fake, { permission, requestPermission: vi.fn(async () => permission) });
  Object.defineProperty(window, 'Notification', { value: Fake, configurable: true, writable: true });
  return Fake;
}

afterEach(() => {
  if (original) {Object.defineProperty(window, 'Notification', original);}
  sessionStorage.clear();
});

describe('sem a API Notification', () => {
  beforeEach(removeNotificationApi);

  it('helpers não lançam e respondem "sem suporte"', async () => {
    expect(canShowNotifications()).toBe(false);
    expect(getNotificationPermission()).toBe('unsupported');
    expect(getPushNotificationPermission()).toBe('denied');
    expect(isPushNotificationSupported()).toBe(false);
    await expect(requestNotificationPermission()).resolves.toBe(false);
    expect(() => showSystemNotification('x')).not.toThrow();
  });

  it('o hook do sino monta sem erro', async () => {
    const errors: unknown[] = [];
    const onError = (e: ErrorEvent) => { errors.push(e.error); e.preventDefault(); };
    window.addEventListener('error', onError);
    const { useNotifications } = await import('@/hooks/useNotifications');
    const { result } = renderHook(() => useNotifications());
    await waitFor(() => expect(result.current).toBeTruthy());
    window.removeEventListener('error', onError);
    expect(errors).toEqual([]);
  });
});

describe('com a API', () => {
  it('Android: construtor lança "Illegal constructor" e não quebra', () => {
    installNotificationApi('granted', () => { throw new TypeError('Illegal constructor'); });
    expect(() => showSystemNotification('x', { body: 'y' })).not.toThrow();
  });

  it('exibe e não repete a mesma notificação na sessão', () => {
    const Fake = installNotificationApi('granted');
    expect(takeUnshownNotificationIds(['a', 'b'])).toEqual(['a', 'b']);
    expect(takeUnshownNotificationIds(['a', 'b', 'c'])).toEqual(['c']);
    showSystemNotification('x');
    expect(Fake).toHaveBeenCalledTimes(1);
  });

  it('permissão negada não pede de novo', async () => {
    const Fake = installNotificationApi('denied');
    await expect(requestNotificationPermission()).resolves.toBe(false);
    expect(Fake.requestPermission).not.toHaveBeenCalled();
  });
});
