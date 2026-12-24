import { describe, it, expect } from 'vitest';
import { expiryFor, noticeBand, noticeKey, subscriptionNotice } from '@/lib/subscriptionNotice';

const now = new Date(2026, 11, 24, 10, 0); // 24/12/2026 10h

describe('expiryFor: a data certa pelo tipo de usuário', () => {
  it('assinante com teste antigo usa a data da ASSINATURA (antes usava a do teste)', () => {
    const e = expiryFor({ role: 'subscriber', trial_expires_at: '2025-01-01T00:00:00Z', subscription_expires_at: '2027-01-10T12:00:00Z' });
    expect(e?.isTrial).toBe(false);
    expect(e?.date.toISOString()).toBe('2027-01-10T12:00:00.000Z');
  });
  it('teste grátis usa a data do teste; admin e usuário comum não vencem', () => {
    expect(expiryFor({ role: 'trial', trial_expires_at: '2026-12-30T12:00:00Z' })?.isTrial).toBe(true);
    expect(expiryFor({ role: 'admin', trial_expires_at: '2026-12-30T12:00:00Z' })).toBeNull();
    expect(expiryFor({ role: 'user', subscription_expires_at: '2026-12-30T12:00:00Z' })).toBeNull();
  });
});

describe('noticeBand: avisa na faixa inteira, não só em dias exatos', () => {
  it.each([
    [31, null], [30, 'd30'], [20, 'd30'], [8, 'd30'], [7, 'd7'], [4, 'd7'], [3, 'd3'], [2, 'd3'],
    [1, 'tomorrow'], [0, 'today'], [-1, 'expired'], [-40, 'expired'],
  ])('%i dias → %s', (d, band) => expect(noticeBand(d)).toBe(band));
});

describe('subscriptionNotice: textos', () => {
  it('assinatura a 4 dias (antes não avisava nada)', () => {
    const n = subscriptionNotice({ role: 'subscriber', subscription_expires_at: '2026-12-28T15:00:00' }, now)!;
    expect(n).toMatchObject({ band: 'd7', daysLeft: 4, severity: 'reminder', title: 'Sua assinatura vence em 4 dias' });
    expect(n.message).toBe('Vence em 28/12. Renove para continuar usando o PlaniFlow sem interrupção.');
  });
  it('teste grátis amanhã, hoje e terminado', () => {
    expect(subscriptionNotice({ role: 'trial', trial_expires_at: '2026-12-25T08:00:00' }, now)?.title).toBe('Seu teste grátis termina amanhã');
    expect(subscriptionNotice({ role: 'trial', trial_expires_at: '2026-12-24T23:00:00' }, now)?.title).toBe('Seu teste grátis termina hoje');
    const fim = subscriptionNotice({ role: 'trial', trial_expires_at: '2026-12-20T08:00:00' }, now)!;
    expect(fim).toMatchObject({ band: 'expired', severity: 'alert', title: 'Seu teste grátis terminou', message: 'Assine para voltar a usar todos os recursos.' });
  });
  it('longe do vencimento ou sem data: nada', () => {
    expect(subscriptionNotice({ role: 'subscriber', subscription_expires_at: '2027-03-01T00:00:00' }, now)).toBeNull();
    expect(subscriptionNotice({ role: 'subscriber' }, now)).toBeNull();
    expect(subscriptionNotice(null, now)).toBeNull();
  });
  it('chave muda com a faixa e com a data (aviso uma vez por faixa)', () => {
    const a = subscriptionNotice({ role: 'subscriber', subscription_expires_at: '2026-12-28T15:00:00' }, now)!;
    const b = subscriptionNotice({ role: 'subscriber', subscription_expires_at: '2026-12-28T15:00:00' }, new Date(2026, 11, 26, 9))!;
    expect(noticeKey(a)).toBe('d7:2026-12-28');
    expect(noticeKey(b)).toBe('d3:2026-12-28');
  });
});
