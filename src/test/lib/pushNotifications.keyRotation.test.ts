/**
 * Troca das chaves VAPID: inscrições criadas com a chave antiga nunca recebem
 * push. O app precisa reconhecê-las, cancelar e reinscrever com a chave atual.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const deleteEq2 = vi.fn(async () => ({ error: null }));
const insert = vi.fn(async () => ({ error: null }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: () => ({
      delete: () => ({ eq: () => ({ eq: deleteEq2 }) }),
      insert,
    }),
  },
}));

const { VAPID_PUBLIC_KEY, subscriptionUsesCurrentKey, subscribeToPushNotifications, isPushSubscribed } =
  await import('@/lib/pushNotifications');

function keyBytes(b64url: string): ArrayBuffer {
  const bin = atob(b64url.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0)).buffer;
}
const OLD_KEY = 'BNGj1HbKCx7vZUS2oE6rsbJrttyRgC4V9OYbi3RcaWbicZMBwm_m_K5eU8188MRF-sB1imKfONhmuKf2bPffTwI';

function fakeSubscription(endpoint: string, key: ArrayBuffer | null) {
  return {
    endpoint,
    options: { applicationServerKey: key },
    unsubscribe: vi.fn(async () => true),
    toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }),
  } as unknown as PushSubscription & { unsubscribe: ReturnType<typeof vi.fn> };
}

let current: ReturnType<typeof fakeSubscription> | null;
const subscribe = vi.fn(async () => {
  current = fakeSubscription('https://push/new', keyBytes(VAPID_PUBLIC_KEY));
  return current;
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  class FakeNotification { static permission = 'granted'; static requestPermission = async () => 'granted'; }
  vi.stubGlobal('Notification', FakeNotification);
  vi.stubGlobal('PushManager', function PushManager() {});
  const registration = {
    active: {},
    pushManager: { getSubscription: async () => current, subscribe },
  };
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistration: async () => registration, register: async () => registration },
  });
});

describe('subscriptionUsesCurrentKey', () => {
  it('reconhece chave atual, antiga e navegador que não informa', () => {
    expect(subscriptionUsesCurrentKey(fakeSubscription('e', keyBytes(VAPID_PUBLIC_KEY)))).toBe(true);
    expect(subscriptionUsesCurrentKey(fakeSubscription('e', keyBytes(OLD_KEY)))).toBe(false);
    expect(subscriptionUsesCurrentKey(fakeSubscription('e', null))).toBe(true);
  });
});

describe('inscrição com chave antiga', () => {
  it('conta como não inscrito e é refeita com a chave atual', async () => {
    const old = fakeSubscription('https://push/old', keyBytes(OLD_KEY));
    current = old;
    localStorage.setItem('planiflow:push-endpoint', 'https://push/old');

    expect(await isPushSubscribed()).toBe(false);

    const result = await subscribeToPushNotifications('u1');

    expect(old.unsubscribe).toHaveBeenCalled();
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(result?.endpoint).toBe('https://push/new');
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ endpoint: 'https://push/new' }));
    // endpoint antigo removido do banco
    expect(deleteEq2).toHaveBeenCalledWith('endpoint', 'https://push/old');
    expect(await isPushSubscribed()).toBe(true);
  });

  it('inscrição com a chave atual é reaproveitada', async () => {
    current = fakeSubscription('https://push/atual', keyBytes(VAPID_PUBLIC_KEY));
    await subscribeToPushNotifications('u1');
    expect(current.unsubscribe).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
  });
});
