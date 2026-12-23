import { describe, it, expect } from 'vitest';
import { edgeFunctionErrorMessage } from '@/lib/edgeFunctionErrors';

const httpError = (body: unknown) => ({
  name: 'FunctionsHttpError',
  message: 'Edge Function returned a non-2xx status code',
  context: new Response(JSON.stringify(body), { status: 400 }),
});

describe('edgeFunctionErrorMessage', () => {
  it('usa a mensagem do corpo da resposta, não a genérica "non-2xx"', async () => {
    expect(await edgeFunctionErrorMessage(httpError({ error: 'A conta paga precisa ser um cartão de crédito' })))
      .toBe('A conta paga precisa ser um cartão de crédito');
  });

  it('traduz as mensagens de regra conhecidas', async () => {
    expect(await edgeFunctionErrorMessage(httpError({ error: 'Period is locked' })))
      .toMatch(/período está fechado/);
    expect(await edgeFunctionErrorMessage(httpError({ error: 'Account inactive or subscription expired' })))
      .toMatch(/conta está inativa/);
  });

  it('corpo ilegível: cai no texto padrão em vez do genérico', async () => {
    const err = { message: 'Edge Function returned a non-2xx status code', context: new Response('<html>', { status: 502 }) };
    expect(await edgeFunctionErrorMessage(err, 'Falha ao pagar')).toBe('Falha ao pagar');
  });

  it('erro de rede mantém a mensagem (quem chama decide se é offline)', async () => {
    expect(await edgeFunctionErrorMessage({ message: 'Failed to send a request to the Edge Function' }))
      .toBe('Failed to send a request to the Edge Function');
  });

  it('pode ser lido mais de uma vez (usa clone do corpo)', async () => {
    const err = httpError({ error: 'Invalid accounts' });
    await edgeFunctionErrorMessage(err);
    expect(await edgeFunctionErrorMessage(err)).toMatch(/Conta inválida/);
  });
});
