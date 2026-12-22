/**
 * Item 15 (LGPD): nada de valores, nomes, e-mails ou buscas sai para o Sentry.
 */
import { describe, it, expect, vi } from 'vitest';
import { scrubValue, scrubUrl, scrubSentryEvent, scrubBreadcrumb, REDACTED } from '@/lib/privacy';

const setUser = vi.fn();
const setContext = vi.fn();
vi.mock('@sentry/react', () => ({ setUser: (...a: unknown[]) => setUser(...a), setContext: (...a: unknown[]) => setContext(...a) }));

describe('scrubValue', () => {
  it('remove campos sensíveis em qualquer profundidade e mantém os técnicos', () => {
    const out = scrubValue({
      id: 'tx-1', type: 'expense', status: 'completed',
      amount: 1050, description: 'Farmácia', account: { id: 'a1', name: 'Nubank', balance: -900 },
      items: [{ category_name: 'Saúde', count: 2 }],
    }) as Record<string, any>;
    expect(out).toMatchObject({ id: 'tx-1', type: 'expense', status: 'completed', amount: REDACTED, description: REDACTED });
    expect(out.account).toEqual({ id: 'a1', name: REDACTED, balance: REDACTED });
    expect(out.items[0]).toEqual({ category_name: REDACTED, count: 2 });
  });

  it('payload da sincronização serializado em texto (logger.error) também é filtrado', () => {
    const logged = JSON.stringify({ sentPayload: { transaction: { amount: 10.55, description: 'Café', account_id: 'a1' } } });
    const out = scrubValue(logged) as string;
    expect(out).not.toContain('Café');
    expect(out).not.toContain('10.55');
  });

  it('pares chave/valor, e-mails e valores em reais dentro de texto livre', () => {
    const msg = 'Falha "amount": 1500 description=Aluguel para ana@x.com — Disponível: R$ 1.234,56 | Solicitado: R$600';
    const out = scrubValue(msg) as string;
    expect(out).not.toMatch(/1500|Aluguel|ana@x\.com|1\.234,56|600/);
    expect(out).toContain('[email]');
  });
});

describe('scrubUrl', () => {
  it('mantém caminho, select e order; esconde valores dos filtros (inclui busca)', () => {
    const url = 'https://supabase.planiflow.com.br/rest/v1/transactions?select=id,amount&user_id=eq.u1&description=ilike.*farmacia*&order=date.desc';
    const out = scrubUrl(url);
    expect(out).toContain('/rest/v1/transactions?select=id,amount');
    expect(out).toContain('order=date.desc');
    expect(out).not.toContain('farmacia');
    expect(out).toContain(`description=${REDACTED}`);
  });
});

describe('scrubSentryEvent / scrubBreadcrumb', () => {
  it('usuário só com id/role; request sem dados; contexto do app mantido; contexto custom filtrado', () => {
    const out = scrubSentryEvent({
      user: { id: 'u1', email: 'ana@x.com', username: 'Ana', ip_address: '1.2.3.4', role: 'admin' },
      request: { url: 'https://x/rest/v1/accounts?name=eq.Nubank', data: '{"amount":1}', cookies: 'sb=…', headers: { Authorization: 'Bearer x' } },
      contexts: { app: { name: 'Plani', version: '1.0' }, transaction: { amount: 1050, accountId: 'a1' } },
      extra: { additionalData: [{ balance: 100 }] },
      exception: { values: [{ value: 'Saldo insuficiente. Disponível: R$ 600,00' }] },
    });
    expect(out.user).toEqual({ id: 'u1', role: 'admin' });
    expect(out.request).toEqual({ url: `https://x/rest/v1/accounts?name=${REDACTED}` });
    expect(out.contexts!.app).toEqual({ name: 'Plani', version: '1.0' });
    expect(out.contexts!.transaction).toEqual({ amount: REDACTED, accountId: 'a1' });
    expect(JSON.stringify(out.extra)).not.toContain('100');
    expect(out.exception!.values![0].value).not.toContain('600');
  });

  it('breadcrumb de requisição ao Supabase não leva o termo de busca', () => {
    const crumb = scrubBreadcrumb({ category: 'fetch', data: { url: 'https://x/rest/v1/transactions?description=ilike.*salario*', method: 'GET', status_code: 200 } });
    expect(String(crumb.data!.url)).not.toContain('salario');
    expect(crumb.data!.method).toBe('GET');
    expect(crumb.data!.status_code).toBe(200);
  });
});

describe('helpers do Sentry', () => {
  it('setSentryUser não envia e-mail nem nome; setSentryContext filtra valores', async () => {
    const { setSentryUser, setSentryContext } = await import('@/lib/sentry');
    setSentryUser({ id: 'u1', email: 'ana@x.com', username: 'Ana', role: 'user' });
    expect(setUser).toHaveBeenCalledWith({ id: 'u1', role: 'user' });
    setSentryContext('transaction', { type: 'expense', amount: 1050, accountId: 'a1' });
    expect(setContext).toHaveBeenCalledWith('transaction', { type: 'expense', amount: REDACTED, accountId: 'a1' });
  });
});
