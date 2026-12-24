import { describe, it, expect } from 'vitest';
import { pushUnavailableReason } from '@/lib/pushNotifications';

const android = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36';
const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1';
const ipadDesktop = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.5 Safari/605.1.15';

describe('pushUnavailableReason (explica por que não há notificações)', () => {
  it('endereço sem HTTPS (teste pelo IP da rede local)', () => {
    expect(pushUnavailableReason({ isSecureContext: false, userAgent: android, standalone: false })).toBe('insecure');
  });

  it('iPhone no Safari sem o app na tela de início', () => {
    expect(pushUnavailableReason({ isSecureContext: true, userAgent: iphone, standalone: false })).toBe('ios-not-installed');
    expect(pushUnavailableReason({ isSecureContext: true, userAgent: ipadDesktop, maxTouchPoints: 5, standalone: false })).toBe('ios-not-installed');
  });

  it('iPhone com o app instalado ou outros navegadores: navegador sem suporte', () => {
    expect(pushUnavailableReason({ isSecureContext: true, userAgent: iphone, standalone: true })).toBe('unsupported');
    expect(pushUnavailableReason({ isSecureContext: true, userAgent: ipadDesktop, maxTouchPoints: 0, standalone: false })).toBe('unsupported');
    expect(pushUnavailableReason({ isSecureContext: true, userAgent: android, standalone: false })).toBe('unsupported');
  });
});
