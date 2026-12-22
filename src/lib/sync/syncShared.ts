/**
 * Peças comuns da sincronização da fila offline (gerenciador e handlers).
 * Extraído de offlineSync.ts (auditoria, item 23) sem mudar comportamento.
 */
import { offlineQueue, type QueuedOperation } from '../offlineQueue';
import { offlineDatabase } from '../offlineDatabase';
import { logger } from '../logger';
import { withTimeout } from '../timeout';
import { newClientId } from '../clientId';

/**
 * Payload de uma operação da fila offline: JSON vindo do IndexedDB, com formato
 * diferente por tipo de operação. É validado no servidor (Zod nas Edge Functions
 * e checagens nas funções SQL); aqui é tratado como dinâmico de forma explícita.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SyncPayload = Record<string, any>;

export const TEMP_ID_PREFIX = 'temp-';
/** Limite de cada chamada ao servidor dentro de uma operação. */
export const OPERATION_TIMEOUT = 30000;

export const isTempIdValue = (v: unknown): v is string => typeof v === 'string' && v.startsWith(TEMP_ID_PREFIX);

/** Chamada ao servidor com o limite de tempo de operação. */
export const timed = <T>(promise: PromiseLike<T>, message: string): Promise<T> =>
  withTimeout(Promise.resolve(promise), OPERATION_TIMEOUT, message);

// ---------------------------------------------------------------------------
// Erros
// ---------------------------------------------------------------------------

/**
 * A operação depende de um registro criado offline cuja criação ainda está na
 * fila: fica para a próxima rodada, sem contar como tentativa.
 */
export class DeferredOperationError extends Error {}

/** Falha que não se resolve tentando de novo: vai direto para "falhou". */
export class PermanentSyncError extends Error {}

/**
 * O supabase-js NÃO lança exceção em erro HTTP/SQL: devolve `{ error }`.
 * Toda operação da fila precisa passar por um destes asserts; caso contrário
 * uma falha é tratada como sucesso e a operação sai da fila (perda silenciosa).
 */
export type RecordResult = { success?: boolean; error?: string; error_message?: string; message?: string };

export async function assertInvokeOk(
  response: { data: unknown; error: unknown },
  label: string
): Promise<RecordResult | null> {
  if (response.error) {
    const err = response.error as { message?: string; context?: { json?: () => Promise<unknown> } };
    let message = err.message || 'erro desconhecido';
    // FunctionsHttpError traz o Response em `context`; o corpo tem a mensagem real
    try {
      const body = (await err.context?.json?.()) as { error?: string } | undefined;
      if (body?.error) {message = body.error;}
    } catch {
      // corpo não é JSON ou já foi lido - mantém a mensagem genérica
    }
    throw new Error(`${label}: ${message}`);
  }
  return assertRecordOk(response.data, label);
}

export function assertRecordOk(data: unknown, label: string): RecordResult | null {
  const record = (Array.isArray(data) ? data[0] : data) as RecordResult | null | undefined;
  if (record && typeof record === 'object' && record.success === false) {
    throw new Error(`${label}: ${record.error || record.error_message || record.message || 'falha sem mensagem'}`);
  }
  return record ?? null;
}

export function assertDbOk(response: { error: unknown }, label: string): void {
  if (response.error) {
    const message = (response.error as { message?: string }).message || 'erro desconhecido';
    throw new Error(`${label}: ${message}`);
  }
}

// ---------------------------------------------------------------------------
// IDs temporários
// ---------------------------------------------------------------------------

export interface SyncContext {
  /** ID temporário -> ID real (persistido em IndexedDB) */
  tempIdMap: Map<string, string>;
  /** Temporários cuja criação ainda está na fila */
  pendingTempIds: Set<string>;
}

const ID_KEY_RE = /(^id$|_id$|_ids$)/;

/**
 * Troca, em qualquer profundidade, IDs temporários pelos reais (campos `id`,
 * `*_id`, `*_ids`, inclusive dentro de listas como parcelas e linhas de
 * importação). Devolve os temporários que ficaram sem correspondência.
 */
export function resolveTempIds(node: unknown, map: Map<string, string>, unresolved: Set<string>, key = ''): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => resolveTempIds(item, map, unresolved, key));
  }
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      out[k] = resolveTempIds(v, map, unresolved, k);
    }
    return out;
  }
  if (ID_KEY_RE.test(key) && isTempIdValue(node)) {
    const real = map.get(node);
    if (real) {return real;}
    unresolved.add(node);
  }
  return node;
}

/** A versão real vem do servidor no sync-down; a cópia temporária local sai. */
export async function removeLocalTempCopy(tempId: string): Promise<void> {
  try {
    await offlineDatabase.deleteLocalRecord(tempId);
  } catch (error) {
    // Não falha a operação (já gravada no servidor); a varredura tenta de novo
    logger.warn(`Não foi possível remover a cópia local ${tempId}:`, error);
  }
}

/** Registra ID temporário -> real na memória da rodada E no IndexedDB. */
export async function recordTempId(ctx: SyncContext, tempId: string | null, realId: string | undefined): Promise<void> {
  if (!tempId || !realId) {return;}
  ctx.tempIdMap.set(tempId, realId);
  ctx.pendingTempIds.delete(tempId);
  await offlineDatabase.saveTempIdMapping(tempId, realId);
  await removeLocalTempCopy(tempId);
}

// ---------------------------------------------------------------------------
// Chaves de idempotência
// ---------------------------------------------------------------------------

/**
 * Garante uma chave de idempotência para a operação, GRAVADA na fila antes
 * do envio. Se a resposta se perder depois do COMMIT, a próxima tentativa
 * reenvia a mesma chave e o servidor não cria outro lançamento.
 */
export async function ensureClientId(operation: QueuedOperation, payload: SyncPayload): Promise<string> {
  let clientId = operation.data.client_id;
  if (typeof clientId !== 'string' || clientId.length === 0) {
    clientId = newClientId();
    operation.data = { ...operation.data, client_id: clientId };
    await offlineQueue.updateData(operation.id, operation.data);
  }
  payload.client_id = clientId;
  return clientId as string;
}

/** Uma chave por item (parcelas, linhas de importação), gravada antes do envio. */
export async function ensureClientIdList(operation: QueuedOperation, payload: SyncPayload, count: number): Promise<string[]> {
  let ids = operation.data.client_ids as string[] | undefined;
  if (!Array.isArray(ids) || ids.length !== count) {
    ids = Array.from({ length: count }, () => newClientId());
    operation.data = { ...operation.data, client_ids: ids };
    await offlineQueue.updateData(operation.id, operation.data);
  }
  payload.client_ids = ids;
  return ids;
}

// ---------------------------------------------------------------------------
// Contrato dos handlers
// ---------------------------------------------------------------------------

/** Tudo o que um handler recebe para sincronizar uma operação. */
export interface SyncEnv {
  operation: QueuedOperation;
  /** Dados da operação com IDs temporários já trocados pelos reais. */
  payload: SyncPayload;
  /** Usuário logado (só `logout` roda sem usuário). */
  userId: string;
  ctx: SyncContext;
  /** ID temporário da própria criação, para registrar o ID real depois. */
  originalTempId: string | null;
}

export type SyncHandler = (env: SyncEnv) => Promise<void>;
