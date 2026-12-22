/**
 * Filtro de dados pessoais/financeiros para tudo que SAI do aparelho rumo a
 * serviços de terceiros (Sentry: erros, mensagens, breadcrumbs, contexto).
 *
 * Aplicado centralmente nos ganchos do Sentry (beforeSend/beforeBreadcrumb),
 * por onde passam também logger.ts e monitoring.ts, que chamam o Sentry direto.
 *
 * Mantém: IDs técnicos, tipos, status, contagens, nomes de ação/rota.
 * Remove: valores, saldos, limites, descrições, nomes, e-mails, telefones,
 *         termos de busca, tokens — inclusive dentro de textos com JSON e de
 *         parâmetros de URL (filtros do PostgREST).
 */
export const REDACTED = '[filtrado]';

const SENSITIVE_KEY_RE =
  /amount|balance|valor|saldo|limit|price|total|income|expense|description|descri|memo|note|email|e-mail|name|nome|whatsapp|phone|telefone|cpf|cnpj|address|endere|token|password|senha|secret|authorization|apikey|search|query|payload|body/i;
// Chaves técnicas que contêm palavras acima mas não são sensíveis
const SAFE_KEYS = new Set(['id', 'type', 'status', 'role', 'category', 'action', 'level', 'count', 'name_space', 'transaction_type', 'account_type']);

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
// Valores em reais em texto livre: "R$ 1.234,56", "R$600", "-R$ 10,00"
const BRL_IN_TEXT_RE = /R\$\s?-?\s?\d[\d.\s]*(?:,\d{1,2})?/g;
// "amount": 123 | amount=123 | 'description': 'Café'
const KV_IN_TEXT_RE = new RegExp(
  // valor: "entre aspas" | 'entre aspas' | número | palavra sem aspas (ex.: description=Aluguel)
  `(["']?(?:${SENSITIVE_KEY_RE.source})["']?\\s*[:=]\\s*)("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'|-?\\d+(?:[.,]\\d+)?|[^\\s,;&|"'{}\\[\\]]+)`,
  'gi'
);

const MAX_DEPTH = 8;

function scrubString(value: string): string {
  const trimmed = value.trim();
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      return JSON.stringify(scrubValue(JSON.parse(trimmed)));
    } catch {
      // não era JSON válido: segue para a limpeza por padrão
    }
  }
  return value
    .replace(KV_IN_TEXT_RE, `$1"${REDACTED}"`)
    .replace(EMAIL_RE, '[email]')
    .replace(BRL_IN_TEXT_RE, `R$ ${REDACTED}`);
}

/** Limpa recursivamente objetos, listas e textos. */
export function scrubValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) {return value;}
  if (typeof value === 'string') {return scrubString(value);}
  if (typeof value !== 'object') {return value;}
  if (depth >= MAX_DEPTH) {return REDACTED;}
  if (value instanceof Error) {
    return { name: value.name, message: scrubString(value.message) };
  }
  if (Array.isArray(value)) {return value.map((v) => scrubValue(v, depth + 1));}

  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    out[key] = !SAFE_KEYS.has(key) && SENSITIVE_KEY_RE.test(key) ? REDACTED : scrubValue(v, depth + 1);
  }
  return out;
}

/** Remove os VALORES dos parâmetros da query (filtros do PostgREST, busca), mantém os nomes. */
export function scrubUrl(url: string): string {
  const q = url.indexOf('?');
  if (q < 0) {return url;}
  const base = url.slice(0, q);
  const params = url.slice(q + 1).split('&').map((pair) => {
    const eq = pair.indexOf('=');
    const key = eq < 0 ? pair : pair.slice(0, eq);
    return key === 'select' || key === 'order' ? pair : `${key}=${REDACTED}`;
  });
  return `${base}?${params.join('&')}`;
}

type SentryLikeBreadcrumb = { category?: string; message?: string; data?: Record<string, unknown> };
type SentryLikeEvent = {
  user?: Record<string, unknown> | null;
  extra?: Record<string, unknown>;
  contexts?: Record<string, unknown>;
  message?: string;
  breadcrumbs?: SentryLikeBreadcrumb[];
  request?: { url?: string; query_string?: unknown; data?: unknown; cookies?: unknown; headers?: unknown };
  exception?: { values?: Array<{ value?: string }> };
};

// Contextos montados pelo próprio app em beforeSend (técnicos, sem dados pessoais)
const TECHNICAL_CONTEXTS = new Set(['app', 'runtime', 'device', 'session', 'os', 'browser', 'trace', 'react', 'culture']);

export function scrubBreadcrumb<T extends SentryLikeBreadcrumb>(crumb: T): T {
  const out = { ...crumb };
  if (out.message) {out.message = scrubString(out.message);}
  if (out.data) {
    const data = { ...out.data };
    if (typeof data.url === 'string') {data.url = scrubUrl(data.url);}
    for (const k of Object.keys(data)) {
      if (k !== 'url') {data[k] = !SAFE_KEYS.has(k) && SENSITIVE_KEY_RE.test(k) ? REDACTED : scrubValue(data[k], 1);}
    }
    out.data = data;
  }
  return out;
}

export function scrubSentryEvent<T extends SentryLikeEvent>(event: T): T {
  const out = { ...event };
  if (out.user) {
    // Só identificadores técnicos: nada de e-mail, nome ou IP
    out.user = { id: out.user.id, ...(out.user.role ? { role: out.user.role } : {}) };
  }
  if (out.message) {out.message = scrubString(out.message);}
  if (out.extra) {out.extra = scrubValue(out.extra) as Record<string, unknown>;}
  if (out.contexts) {
    const contexts: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(out.contexts)) {
      contexts[k] = TECHNICAL_CONTEXTS.has(k) ? v : scrubValue(v);
    }
    out.contexts = contexts;
  }
  if (out.breadcrumbs) {out.breadcrumbs = out.breadcrumbs.map((b) => scrubBreadcrumb(b));}
  if (out.request) {
    out.request = { ...out.request, url: out.request.url ? scrubUrl(out.request.url) : out.request.url };
    delete out.request.query_string;
    delete out.request.data;
    delete out.request.cookies;
    delete out.request.headers;
  }
  if (out.exception?.values) {
    out.exception = { ...out.exception, values: out.exception.values.map((v) => ({ ...v, value: v.value ? scrubString(v.value) : v.value })) };
  }
  return out;
}
