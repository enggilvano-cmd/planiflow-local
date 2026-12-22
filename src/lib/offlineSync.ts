import type { QueuedOperation } from './offlineQueue';
import { offlineQueue } from './offlineQueue';
import { offlineDatabase } from './offlineDatabase';
import { supabase } from '@/integrations/supabase/client';
import { logger } from './logger';
import { getErrorMessage, handleError } from './errorUtils';
import { withTimeout, TimeoutError } from './timeout';

/**
 * Payload de uma operação da fila offline: JSON vindo do IndexedDB, com formato
 * diferente por tipo de operação. É validado no servidor (Zod nas Edge Functions
 * e checagens nas funções SQL); aqui é tratado como dinâmico de forma explícita.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SyncPayload = Record<string, any>; // ✅ BUG FIX #3: Timeout import
import type { Transaction, Account, Category, TransactionDTO } from '@/types';
import { toast } from 'sonner';
import { queryClient, queryKeys } from './queryClient';
import { getMonthsAgoUTC } from './timezone';
import { offlineSyncRateLimiter } from './rateLimiter';
import { toLocalDateString } from '@/lib/dateUtils';
import type { TablesInsert } from '@/integrations/supabase/types';
import { newClientId, isMissingRpc } from './clientId';

const MAX_RETRIES = 5;
const SYNC_MONTHS = 12; // Aligned with useTransactions.tsx (1 year history)
const TEMP_ID_PREFIX = 'temp-'; // Normalization of temporary ID prefix
const SYNC_TIMEOUT = 300000; // 5 minutes timeout per sync operation
const OPERATION_LOCK_TIMEOUT = 60000; // 1 minute timeout per individual operation
const CIRCUIT_BREAKER_THRESHOLD = 5; // Failures before opening circuit
const CIRCUIT_BREAKER_TIMEOUT = 60000; // 1 minute before retry
// Cópias temporárias mais novas que isto não são varridas (podem ter sido
// gravadas no IndexedDB um instante antes de a criação entrar na fila)
const TEMP_RECORD_MIN_AGE_MS = 2 * 60 * 1000;

/**
 * O supabase-js NÃO lança exceção em erro HTTP/SQL: devolve `{ error }`.
 * Toda operação da fila precisa passar por um destes asserts; caso contrário
 * uma falha é tratada como sucesso e a operação sai da fila (perda silenciosa).
 */
type RecordResult = { success?: boolean; error?: string; error_message?: string; message?: string };

async function assertInvokeOk(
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

function assertRecordOk(data: unknown, label: string): RecordResult | null {
  const record = (Array.isArray(data) ? data[0] : data) as RecordResult | null | undefined;
  if (record && typeof record === 'object' && record.success === false) {
    throw new Error(`${label}: ${record.error || record.error_message || record.message || 'falha sem mensagem'}`);
  }
  return record ?? null;
}

/**
 * A operação depende de um registro criado offline cuja criação ainda está na
 * fila: fica para a próxima rodada, sem contar como tentativa.
 */
class DeferredOperationError extends Error {}

/** Falha que não se resolve tentando de novo: vai direto para "falhou". */
class PermanentSyncError extends Error {}

interface SyncContext {
  /** ID temporário -> ID real (persistido em IndexedDB) */
  tempIdMap: Map<string, string>;
  /** Temporários cuja criação ainda está na fila */
  pendingTempIds: Set<string>;
}

const CREATE_TYPES_WITH_TEMP_ID = new Set(['transaction', 'add_account', 'add_category']);
const DELETE_TYPES = new Set(['delete', 'delete_account', 'delete_category']);
const ID_KEY_RE = /(^id$|_id$|_ids$)/;
const isTempIdValue = (v: unknown): v is string => typeof v === 'string' && v.startsWith(TEMP_ID_PREFIX);

/**
 * Troca, em qualquer profundidade, IDs temporários pelos reais (campos `id`,
 * `*_id`, `*_ids`, inclusive dentro de listas como parcelas e linhas de
 * importação). Devolve os temporários que ficaram sem correspondência.
 */
function resolveTempIds(node: unknown, map: Map<string, string>, unresolved: Set<string>, key = ''): unknown {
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

function assertDbOk(response: { error: unknown }, label: string): void {
  if (response.error) {
    const message = (response.error as { message?: string }).message || 'erro desconhecido';
    throw new Error(`${label}: ${message}`);
  }
}

class OfflineSyncManager {
  // ✅ BUG FIX #2: Race condition prevention - Promise-based atomic lock
  private lockPromise: Promise<void> | null = null;
  private lockResolver: (() => void) | null = null;
  
  private operationLocks = new Map<string, { timestamp: number; promise: Promise<void> }>();
  private abortController: AbortController | null = null;
  private circuitBreakerFailures = 0;
  private circuitBreakerOpenUntil = 0;
  private syncLockName = 'offline-sync-lock';
  
  // ✅ BUG FIX #2: Derived from lockPromise - NOT independent boolean
  // This prevents race conditions by checking if a lock promise exists
  private get isSyncing(): boolean {
    return this.lockPromise !== null;
  }
  
  // ✅ BUG FIX #2: Derived sync promise for status checking
  private get syncPromise(): Promise<void> | null {
    return this.lockPromise;
  }

  // ✅ BUG FIX #2: Acquire atomic lock (works across tabs + threads)
  private async acquireSyncLock(): Promise<() => void> {
    // Se houver lock anterior, aguardar (com timeout para evitar deadlock)
    if (this.lockPromise) {
      logger.debug('Waiting for previous sync lock...');
      try {
        // Timeout de 30 segundos para aguardar lock anterior
        await Promise.race([
          this.lockPromise,
          new Promise((_, reject) => 
            setTimeout(() => reject(new Error('Timeout waiting for previous lock')), 30000)
          )
        ]);
      } catch (error) {
        logger.warn('Error waiting for previous lock:', error);
        // Continue anyway - may be a stale lock
      }
    }

    // Criar novo lock com resolver garantido
    let resolver: (() => void) | undefined;
    const lockPromise = new Promise<void>(resolve => {
      resolver = resolve;
    });

    if (!resolver) {
      throw new Error('Lock resolver not initialized');
    }

    this.lockPromise = lockPromise;
    this.lockResolver = resolver;
    
    logger.debug('✅ Acquired sync lock');
    
    // Retornar função para liberar lock (idempotent - pode ser chamada múltiplas vezes)
    const releaseLock = () => {
      if (this.lockPromise === lockPromise) {
        resolver?.();
        this.lockPromise = null;
        this.lockResolver = null;
        logger.debug('🔓 Released sync lock');
      } else {
        logger.debug('Lock already released or superceded');
      }
    };
    
    return releaseLock;
  }

  async syncAll(): Promise<void> {
    if (!navigator.onLine) {
      logger.debug('Offline - skipping sync');
      return;
    }
    
    // ✅ BUG FIX #5: Circuit Breaker Pattern
    if (this.isCircuitOpen()) {
      logger.warn('Circuit breaker is open, skipping sync');
      return;
    }
    
    // ✅ BUG FIX #2: Race Condition - Use Web Locks API quando disponível
    if ('locks' in navigator) {
      try {
        await navigator.locks.request(
          this.syncLockName,
          { mode: 'exclusive', ifAvailable: true },
          async (lock) => {
            if (!lock) {
              logger.info('Another sync is already in progress (Web Lock held)');
              return;
            }
            logger.info('✅ Acquired Web Lock, starting sync...');
            await this.performSyncWithCircuitBreaker();
          }
        );
      } catch (error) {
        logger.error('Error with Web Locks API, falling back to Promise lock:', error);
        // Fallback para Promise lock se Web Locks falhar
        const releaseLock = await this.acquireSyncLock();
        try {
          await this.performSyncWithCircuitBreaker();
        } finally {
          releaseLock();
        }
      }
    } else {
      // Fallback para Promise-based lock (browsers sem Web Locks API)
      logger.debug('Web Locks API not available, using Promise-based lock');
      const releaseLock = await this.acquireSyncLock();
      try {
        await this.performSyncWithCircuitBreaker();
      } finally {
        releaseLock();
      }
    }
  }

  private isCircuitOpen(): boolean {
    if (this.circuitBreakerFailures >= CIRCUIT_BREAKER_THRESHOLD) {
      const now = Date.now();
      if (now < this.circuitBreakerOpenUntil) {
        return true;
      } else {
        // Reset circuit breaker after timeout
        logger.info('Circuit breaker timeout expired, resetting');
        this.circuitBreakerFailures = 0;
        this.circuitBreakerOpenUntil = 0;
        return false;
      }
    }
    return false;
  }

  private recordCircuitBreakerFailure(): void {
    this.circuitBreakerFailures++;
    if (this.circuitBreakerFailures >= CIRCUIT_BREAKER_THRESHOLD) {
      this.circuitBreakerOpenUntil = Date.now() + CIRCUIT_BREAKER_TIMEOUT;
      logger.error(`Circuit breaker opened after ${CIRCUIT_BREAKER_THRESHOLD} failures. Will retry after ${CIRCUIT_BREAKER_TIMEOUT/1000}s`);
      toast.error('Servidor temporariamente indisponível. Aguarde um momento.');
    }
  }

  private recordCircuitBreakerSuccess(): void {
    if (this.circuitBreakerFailures > 0) {
      logger.info('Circuit breaker reset after successful operation');
      this.circuitBreakerFailures = 0;
      this.circuitBreakerOpenUntil = 0;
    }
  }

  private async performSyncWithCircuitBreaker(): Promise<void> {
    this.abortController = new AbortController();
    
    // Cleanup stale locks before starting
    this.cleanupStaleLocks();
    
    try {
      // ✅ BUG FIX #3: Envolver sync com timeout
      await withTimeout(
        this.performSync(),
        SYNC_TIMEOUT,
        `Sync operation timed out after ${SYNC_TIMEOUT / 1000}s`
      );
      this.recordCircuitBreakerSuccess();
    } catch (error) {
      this.recordCircuitBreakerFailure();
      throw error;
    } finally {
      this.abortController = null;
    }
  }

  private async performSync(): Promise<void> {
    try {
      // 1. Processar Fila de Operações Pendentes
      const operations = await offlineQueue.getAll();
      
      if (operations.length > 0) {
        logger.info(`Syncing ${operations.length} queued operations`);
        
        // Sort by timestamp to maintain ordering
        operations.sort((a, b) => a.timestamp - b.timestamp);

        let successCount = 0;
        let failCount = 0;
        let deferredCount = 0;
        // Mapa permanente (IndexedDB): sobrevive entre rodadas. Antes era recriado
        // a cada rodada e edições/exclusões de registros criados offline numa
        // rodada anterior eram descartadas como "sucesso".
        const ctx: SyncContext = {
          tempIdMap: await offlineDatabase.getTempIdMap(),
          // Temporários cuja criação ainda está na fila (não falhou de vez)
          pendingTempIds: new Set(
            operations
              .filter((op) => op.status !== 'failed' && CREATE_TYPES_WITH_TEMP_ID.has(op.type) && isTempIdValue(op.data?.id))
              .map((op) => op.data.id as string)
          ),
        };

        for (const operation of operations) {
          // Check for abortion
          if (this.abortController?.signal.aborted) {
            logger.info('Sync aborted, stopping operation processing');
            break;
          }

          // Skip operations that have already failed permanently
          if (operation.status === 'failed') {
            logger.debug(`Skipping permanently failed operation: ${operation.type}`);
            continue;
          }

          try {
            // Apply rate limiting to prevent overwhelming the server
            await offlineSyncRateLimiter.waitForSlot();
            
            await this.syncOperationWithLock(operation, ctx);
            await offlineQueue.dequeue(operation.id);
            successCount++;
          } catch (error: unknown) {
            if (this.abortController?.signal.aborted) {
              logger.info('Operation aborted during sync');
              break;
            }

            if (error instanceof DeferredOperationError) {
              // Fica na fila sem gastar tentativa: roda depois que a criação sincronizar
              logger.info(`Operação ${operation.type} adiada: ${error.message}`);
              deferredCount++;
              continue;
            }

            const { message } = handleError(error);
            logger.error(`Failed to sync operation ${operation.id}: ${message}`);
            failCount++;

            const isPermanent = error instanceof PermanentSyncError;
            if (isPermanent || operation.retries >= MAX_RETRIES) {
              // A criação falhou de vez: dependentes desta rodada também não terão o ID real
              if (CREATE_TYPES_WITH_TEMP_ID.has(operation.type) && isTempIdValue(operation.data?.id)) {
                ctx.pendingTempIds.delete(operation.data.id as string);
              }
              // Extrair descrição da operação para mensagem mais informativa
              const description = operation.data?.description || 
                                 operation.data?.name || 
                                 operation.type;
              
              logger.error(`Falha permanente ao sincronizar ${operation.type}:`, {
                operationId: operation.id,
                data: operation.data,
                lastError: message,
                retries: operation.retries
              });
              
              toast.error(
                `Falha permanente: ${description}. ` +
                `Erro: ${message.substring(0, 100)}. ` +
                `Acesse Configurações > Limpar Erros para remover.`,
                { duration: 10000 }
              );
              
              // CRITICAL FIX: Mark as failed instead of removing
              await offlineQueue.markAsFailed(operation.id, message);
            } else {
              await offlineQueue.updateRetries(operation.id, operation.retries + 1);
            }
          }
        }
        
        if (successCount > 0) {toast.success(`${successCount} operações sincronizadas.`);}
        if (failCount > 0) {logger.warn(`${failCount} operações falharam no sync.`);}
        if (deferredCount > 0) {logger.info(`${deferredCount} operações adiadas aguardando criações pendentes.`);}
        
        // Log rate limiter statistics
        const stats = offlineSyncRateLimiter.getStats();
        logger.info('Rate limiter stats:', {
          queueLength: stats.queueLength,
          isProcessing: stats.isProcessing,
          availableTokens: stats.availableTokens
        });
      }

      // 2. Limpar cópias temporárias órfãs (inclusive as acumuladas antes desta correção)
      if (!this.abortController?.signal.aborted) {
        await this.purgeOrphanTempRecords();
      }

      // 3. Baixar Dados Atualizados do Servidor (Sync Down)
      if (!this.abortController?.signal.aborted) {
        await this.syncDataFromServer();
      }
      
    } catch (error: unknown) {
      if (this.abortController?.signal.aborted) {
        logger.info('Sync was aborted');
      } else {
        logger.error('Critical sync error:', error);
      }
    }
  }

  async clearFailedOperations(): Promise<number> {
    try {
      const count = await offlineQueue.clearFailed();
      if (count > 0) {
        toast.success(`${count} operações com falha foram removidas.`);
        // Invalidar queries para atualizar UI
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.transactionsBase }),
          queryClient.invalidateQueries({ queryKey: queryKeys.accounts }),
          queryClient.invalidateQueries({ queryKey: queryKeys.categories }),
        ]);
      } else {
        toast.info('Nenhuma operação com falha encontrada.');
      }
      return count;
    } catch (error) {
      logger.error('Failed to clear failed operations:', error);
      toast.error('Erro ao limpar operações com falha.');
      throw error;
    }
  }

  async getFailedOperationsCount(): Promise<number> {
    try {
      const failed = await offlineQueue.getFailedOperations();
      return failed.length;
    } catch (error) {
      logger.error('Failed to get failed operations count:', error);
      return 0;
    }
  }

  async syncDataFromServer(): Promise<void> {
    if (!navigator.onLine) {return;}

    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {return;}

      // ✅ BUG FIX #12: Use UTC for consistent server sync
      const dateFrom = getMonthsAgoUTC(SYNC_MONTHS);

      // ✅ BUG FIX #3: Timeout para cada query (30s por padrão)
      const QUERY_TIMEOUT = 30000;

      // Transactions - Fetch all with pagination to avoid data loss
      let allTransactions: TransactionDTO[] = [];
      let page = 0;
      const pageSize = 1000;
      let hasMore = true;

      while (hasMore) {
        const { data: pageData, error } = await withTimeout(
          supabase
            .from('transactions')
            .select('*')
            .eq('user_id', user.id)
            .gte('date', dateFrom)
            .order('date', { ascending: false })
            // id: desempate único — só por data, linhas do mesmo dia podiam ser puladas/repetidas entre páginas
            .order('id', { ascending: true })
            .range(page * pageSize, (page + 1) * pageSize - 1),
          QUERY_TIMEOUT,
          `Transactions page ${page} query timed out after ${QUERY_TIMEOUT / 1000}s`
        );

        if (error) {throw error;}

        if (pageData && pageData.length > 0) {
          allTransactions = [...allTransactions, ...(pageData as TransactionDTO[])];
          if (pageData.length < pageSize) {
            hasMore = false;
          } else {
            page++;
          }
        } else {
          hasMore = false;
        }
      }

      if (allTransactions.length > 0) {
        await offlineDatabase.syncTransactions(allTransactions, user.id, dateFrom);
      } else if (page === 0) {
        // Only sync empty if we really got no data on the first page (and no error)
        // This handles the case where the user deleted everything on another device
        await offlineDatabase.syncTransactions([], user.id, dateFrom);
      }

      // Fixed Transactions (Sync separado para garantir que todas sejam baixadas, independente da data)
      const { data: fixedTransactions } = await withTimeout(
        supabase
          .from('transactions')
          .select('*')
          .eq('user_id', user.id)
          .eq('is_fixed', true)
          .is('parent_transaction_id', null),
        QUERY_TIMEOUT,
        `Fixed transactions query timed out after ${QUERY_TIMEOUT / 1000}s`
      );

      if (fixedTransactions) {
        // Salvar transações fixas no banco local e remover as que foram excluídas
        await offlineDatabase.syncFixedTransactions(fixedTransactions as TransactionDTO[], user.id);
      }

      // Accounts
      const { data: accounts } = await withTimeout(
        supabase
          .from('accounts')
          .select('*')
          .eq('user_id', user.id),
        QUERY_TIMEOUT,
        `Accounts query timed out after ${QUERY_TIMEOUT / 1000}s`
      );

      if (accounts) {
        // Conversão de tipos se necessário (limit_amount vs limit)
        const mappedAccounts = accounts.map(acc => ({
          ...acc,
          limit: acc.limit_amount || 0,
        })) as unknown as Account[];
        await offlineDatabase.syncAccounts(mappedAccounts, user.id);
      }

      // Categories
      const { data: categories } = await withTimeout(
        supabase
          .from('categories')
          .select('*')
          .eq('user_id', user.id),
        QUERY_TIMEOUT,
        `Categories query timed out after ${QUERY_TIMEOUT / 1000}s`
      );

      if (categories) {
        await offlineDatabase.syncCategories(categories as Category[], user.id);
      }

      await offlineDatabase.setLastSync('full-sync', Date.now());

      // ✅ Invalidate queries to update UI with fresh data (from DB or Server)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.transactionsBase }),
        queryClient.invalidateQueries({ queryKey: queryKeys.accounts }),
        queryClient.invalidateQueries({ queryKey: queryKeys.categories }),
      ]);

    } catch (error) {
      logger.error('Failed to sync data from server:', error);
    }
  }

  /**
   * Clean up stale operation locks (older than timeout)
   */
  private cleanupStaleLocks(): void {
    const now = Date.now();
    for (const [operationId, lock] of this.operationLocks.entries()) {
      if (now - lock.timestamp > OPERATION_LOCK_TIMEOUT) {
        logger.warn(`Cleaning up stale lock for operation: ${operationId}`);
        this.operationLocks.delete(operationId);
      }
    }
  }

  /**
   * Sync operation with individual lock to prevent duplicate processing
   */
  private async syncOperationWithLock(operation: QueuedOperation, ctx: SyncContext): Promise<void> {
    const lockKey = `${operation.type}-${operation.id}`;
    
    // Check if this operation is already being processed
    const existingLock = this.operationLocks.get(lockKey);
    if (existingLock) {
      logger.info(`Operation ${lockKey} already in progress, waiting...`);
      try {
        await existingLock.promise;
        return;
      } catch (error) {
        logger.warn(`Previous operation ${lockKey} failed, retrying`);
        this.operationLocks.delete(lockKey);
      }
    }

    // Create operation timeout
    const operationTimeout = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('Operation timeout')), OPERATION_LOCK_TIMEOUT);
    });

    // Create the sync promise
    const syncPromise = Promise.race([
      this.syncOperation(operation, ctx),
      operationTimeout
    ]);

    // Register the lock
    this.operationLocks.set(lockKey, {
      timestamp: Date.now(),
      promise: syncPromise
    });

    try {
      await syncPromise;
    } finally {
      this.operationLocks.delete(lockKey);
    }
  }

  /**
   * Detect potential conflicts before syncing an operation
   */
  private async detectConflicts(operation: QueuedOperation, payload: SyncPayload): Promise<void> {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {return;}

    try {
      switch (operation.type) {
        case 'edit':
        case 'delete':
          // Check if the record still exists and hasn't been modified by another client
          if (payload.id || payload.transaction_id || payload.p_transaction_id) {
            const targetId = payload.id || payload.transaction_id || payload.p_transaction_id;
            
            // Skip temp IDs
            if (typeof targetId === 'string' && targetId.startsWith(TEMP_ID_PREFIX)) {
              break;
            }

            const { data: existingRecord, error } = await supabase
              .from('transactions')
              .select('updated_at, description, amount')
              .eq('id', targetId)
              .eq('user_id', user.id)
              .single();

            if (error?.code === 'PGRST116') {
              // Record doesn't exist - convert delete to no-op, edit to warning
              if (operation.type === 'delete') {
                logger.info(`Record ${targetId} already deleted, skipping delete operation`);
                return; // No-op for deletes
              } else {
                logger.warn(`Record ${targetId} not found for edit operation`);
                throw new Error(`Record not found: ${targetId}`);
              }
            }

            if (error) {throw error;}

            // For edits, check if server record is significantly different
            if (operation.type === 'edit' && existingRecord && payload.original_values) {
              const conflicts = this.detectDataConflicts(existingRecord, payload.original_values);
              if (conflicts.length > 0) {
                logger.warn(`Conflicts detected for ${targetId}:`, conflicts);
                // Apply last-write-wins strategy with user notification
                toast.warning(`Conflito detectado em ${payload.updates?.description || 'transação'}. Aplicando última alteração.`);
              }
            }
          }
          break;

        case 'add_account':
          // Check for duplicate account names
          if (payload.name) {
            const { data: existingAccount } = await supabase
              .from('accounts')
              .select('id, name')
              .eq('user_id', user.id)
              .eq('name', payload.name)
              .single();

            if (existingAccount) {
              throw new Error(`Conta "${payload.name}" já existe`);
            }
          }
          break;

        case 'add_category':
          // Check for duplicate category names
          if (payload.name) {
            const { data: existingCategory } = await supabase
              .from('categories')
              .select('id, name')
              .eq('user_id', user.id)
              .eq('name', payload.name)
              .single();

            if (existingCategory) {
              throw new Error(`Categoria "${payload.name}" já existe`);
            }
          }
          break;
      }
    } catch (error: unknown) {
      // Only re-throw non-404 errors
      const message = getErrorMessage(error);
      if (!message.includes('not found') && !message.includes('PGRST116')) {
        throw error;
      }
    }
  }

  /**
   * Detect data conflicts between local and server versions
   */
  private detectDataConflicts(serverRecord: Record<string, unknown>, originalLocalValues: Record<string, unknown>): string[] {
    const conflicts: string[] = [];

    // Check key fields for modifications
    const fieldsToCheck = ['description', 'amount', 'category_id', 'account_id', 'date'];
    
    for (const field of fieldsToCheck) {
      if (serverRecord[field] !== originalLocalValues[field]) {
        conflicts.push(`${field}: server="${serverRecord[field]}" vs original="${originalLocalValues[field]}"`);
      }
    }

    return conflicts;
  }

  /**
   * Garante uma chave de idempotência para a operação, GRAVADA na fila antes
   * do envio. Se a resposta se perder depois do COMMIT, a próxima tentativa
   * reenvia a mesma chave e o servidor não cria outro lançamento.
   */
  private async ensureClientId(operation: QueuedOperation, payload: SyncPayload): Promise<string> {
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
  private async ensureClientIdList(operation: QueuedOperation, payload: SyncPayload, count: number): Promise<string[]> {
    let ids = operation.data.client_ids as string[] | undefined;
    if (!Array.isArray(ids) || ids.length !== count) {
      ids = Array.from({ length: count }, () => newClientId());
      operation.data = { ...operation.data, client_ids: ids };
      await offlineQueue.updateData(operation.id, operation.data);
    }
    payload.client_ids = ids;
    return ids;
  }

  /** Registra ID temporário -> real na memória da rodada E no IndexedDB. */
  private async recordTempId(ctx: SyncContext, tempId: string | null, realId: string | undefined): Promise<void> {
    if (!tempId || !realId) {return;}
    ctx.tempIdMap.set(tempId, realId);
    ctx.pendingTempIds.delete(tempId);
    await offlineDatabase.saveTempIdMapping(tempId, realId);
    await this.removeLocalTempCopy(tempId);
  }

  /** A versão real vem do servidor no sync-down; a cópia temporária local sai. */
  private async removeLocalTempCopy(tempId: string): Promise<void> {
    try {
      await offlineDatabase.deleteLocalRecord(tempId);
    } catch (error) {
      // Não falha a operação (já gravada no servidor); a varredura tenta de novo
      logger.warn(`Não foi possível remover a cópia local ${tempId}:`, error);
    }
  }

  /**
   * Remove cópias temporárias órfãs do cache local: as que não têm mais uma
   * criação na fila. Roda ao fim de cada rodada, com a fila já processada.
   */
  private async purgeOrphanTempRecords(): Promise<void> {
    try {
      const remaining = await offlineQueue.getAll();
      const keep = new Set(
        remaining.map((op) => op.data?.id).filter((id): id is string => isTempIdValue(id))
      );
      const removed = await offlineDatabase.purgeTempRecords(keep, TEMP_RECORD_MIN_AGE_MS);
      if (removed.length > 0) {
        logger.info(`Removidas ${removed.length} cópias temporárias órfãs do cache local`, removed);
      }
    } catch (error) {
      logger.warn('Falha na varredura de cópias temporárias:', error);
    }
  }

  private async syncOperation(operation: QueuedOperation, ctx: SyncContext): Promise<void> {
    const { data: { user } } = await supabase.auth.getUser();

    // Safety check: só logout pode ser feito sem user
    if (!user && operation.type !== 'logout') {
        throw new Error('User not authenticated for sync');
    }

    // Helper para identificar ID temporário
    const isTempId = isTempIdValue;
    const isCreate = CREATE_TYPES_WITH_TEMP_ID.has(operation.type);

    // O próprio ID temporário de uma criação (para registrar o mapeamento depois)
    const originalTempId = isCreate && isTempId(operation.data?.id) ? (operation.data.id as string) : null;

    // Criação já concluída numa rodada anterior (mapeamento gravado, mas a rodada
    // caiu antes de tirar a operação da fila): não reenviar. Contas e categorias
    // não têm chave de idempotência e seriam duplicadas.
    if (originalTempId && ctx.tempIdMap.has(originalTempId)) {
      logger.info(`Criação ${operation.type} já sincronizada antes (${originalTempId}), removendo da fila`);
      return;
    }

    // === DEPENDENCY RESOLUTION ===
    // Cópia profunda (antes era rasa e a resolução alterava `updates` da própria fila)
    const unresolved = new Set<string>();
    const sourceData = { ...operation.data };
    // O ID temporário da própria criação não é dependência (vale também para a fixa,
    // que não entra no mapa porque a função não devolve um ID único da série)
    if (originalTempId || (operation.type === 'add_fixed_transaction' && isTempId(sourceData.id))) {
      delete sourceData.id;
    }
    const payload = resolveTempIds(sourceData, ctx.tempIdMap, unresolved) as SyncPayload;

    // Campos opcionais da transferência que só identificam lançamentos locais
    for (const optional of ['origin_transaction_id', 'destination_transaction_id']) {
      if (isTempId(operation.data?.[optional])) {
        unresolved.delete(operation.data[optional] as string);
        delete payload[optional];
      }
    }

    if (unresolved.size > 0) {
      const waiting = [...unresolved].filter((id) => ctx.pendingTempIds.has(id));
      if (waiting.length > 0) {
        // A criação ainda está na fila (falhou nesta rodada ou vem depois): esperar
        throw new DeferredOperationError(`aguardando criação de ${waiting.join(', ')}`);
      }
      if (DELETE_TYPES.has(operation.type)) {
        // Criação nunca chegou ao servidor e não está mais na fila: nada a excluir
        logger.info(`Exclusão de registro que nunca foi criado no servidor (${[...unresolved].join(', ')}), concluída`);
        return;
      }
      throw new PermanentSyncError(
        `${operation.type}: depende de registro criado offline que não foi sincronizado (${[...unresolved].join(', ')})`
      );
    }

    // === CONFLICT DETECTION ===
    // Depois da resolução, para comparar com o registro real no servidor
    await this.detectConflicts(operation, payload);

    // ✅ BUG FIX #3: Timeout para RPC calls (30s por operação)
    const OPERATION_TIMEOUT = 30000;

    switch (operation.type) {
      case 'transaction': {
        await this.ensureClientId(operation, payload);
        const body = { transaction: payload };
        logger.info('🔄 [SYNC] Payload:', JSON.stringify(body, null, 2));
        const response = await withTimeout(
          supabase.functions.invoke('atomic-transaction', { body }),
          OPERATION_TIMEOUT,
          'Transaction function invocation timed out after 30s'
        );
        logger.info('🔄 [SYNC] Resposta:', JSON.stringify({ data: response.data, error: response.error }, null, 2));
        await assertInvokeOk(response, 'Criar transação');

        // Capture new ID and update map
        const responseData = response.data as { transaction?: { id: string } };
        await this.recordTempId(ctx, originalTempId, responseData?.transaction?.id);
        break;
      }

      case 'edit': {
        // IDs temporários já foram resolvidos (ou a operação foi adiada) acima
        // Telas diferentes enfileiram `id` ou `transaction_id`; a função exige transaction_id
        const editBody = { ...payload, transaction_id: payload.transaction_id ?? payload.id };
        if (!editBody.transaction_id) {
          throw new Error('Editar transação: operação sem ID da transação');
        }
        await assertInvokeOk(
          await withTimeout(
            supabase.functions.invoke('atomic-edit-transaction', { body: editBody }),
            OPERATION_TIMEOUT,
            'Edit transaction function invocation timed out after 30s'
          ),
          'Editar transação'
        );
        break;
      }

      case 'edit_fixed_series': {
        // Série inteira numa única transação no servidor (principal pendente +
        // filhas pendentes); qualquer falha desfaz tudo e a operação fica na fila
        if (!payload.parent_id) {
          throw new PermanentSyncError('Editar série fixa: operação sem ID da série');
        }
        const seriesResponse = await withTimeout(
          supabase.rpc('atomic_edit_fixed_series', {
            p_user_id: user!.id,
            p_parent_id: payload.parent_id,
            p_updates: payload.updates ?? {},
          }),
          OPERATION_TIMEOUT,
          'Edit fixed series RPC timed out after 30s'
        );
        assertDbOk(seriesResponse, 'Editar série fixa');
        assertRecordOk(seriesResponse.data, 'Editar série fixa');
        break;
      }

      case 'delete': {
        // Telas diferentes enfileiram p_transaction_id / transaction_id / id e p_scope / scope.
        // Antes só p_transaction_id|id era lido: exclusões com `transaction_id` iam com NULL,
        // voltavam "not found" e eram dadas como concluídas sem excluir nada.
        const deleteId = payload.p_transaction_id || payload.transaction_id || payload.id;
        const deleteScope = payload.p_scope || payload.scope || 'current';
        if (!deleteId) {
          throw new Error('Excluir transação: operação sem ID da transação');
        }
        const deleteResponse = await withTimeout(
          supabase.rpc('atomic_delete_transaction', {
            p_user_id: user!.id,
            p_transaction_id: deleteId,
            p_scope: deleteScope,
          }),
          OPERATION_TIMEOUT,
          'Delete transaction RPC timed out after 30s'
        );
        assertDbOk(deleteResponse, 'Excluir transação');
        const deleteRecord = (Array.isArray(deleteResponse.data) ? deleteResponse.data[0] : deleteResponse.data) as RecordResult | null;
        // Já excluída (outro dispositivo ou tentativa anterior que chegou ao servidor) = sucesso idempotente
        if (deleteRecord?.success === false && deleteRecord.message === 'Transaction not found') {
          logger.info('Transaction already deleted on server, treating delete as done');
          break;
        }
        assertRecordOk(deleteRecord, 'Excluir transação');
        break;
      }

      case 'transfer':
        await this.ensureClientId(operation, payload);
        await assertInvokeOk(
          await withTimeout(
            supabase.functions.invoke('atomic-transfer', { body: { transfer: payload } }),
            OPERATION_TIMEOUT,
            'Transfer function invocation timed out after 30s'
          ),
          'Transferência'
        );
        break;

      case 'add_account': {
        const { data, error } = await withTimeout(
          supabase.from('accounts').insert({ ...payload, user_id: user!.id } as TablesInsert<'accounts'>).select().single(),
          OPERATION_TIMEOUT,
          'Add account query timed out after 30s'
        );
        if (error) {throw error;}
        await this.recordTempId(ctx, originalTempId, data?.id);
        break;
      }
      
      case 'edit_account':
        assertDbOk(
          await withTimeout(
            supabase.from('accounts').update(payload.updates).eq('id', payload.account_id),
            OPERATION_TIMEOUT,
            'Edit account query timed out after 30s'
          ),
          'Editar conta'
        );
        break;

      case 'delete_account':
        assertDbOk(
          await withTimeout(
            supabase.from('accounts').delete().eq('id', payload.account_id),
            OPERATION_TIMEOUT,
            'Delete account query timed out after 30s'
          ),
          'Excluir conta'
        );
        break;

      case 'add_category': {
        const { data, error } = await withTimeout(
          supabase.from('categories').insert({ ...payload, user_id: user!.id } as TablesInsert<'categories'>).select().single(),
          OPERATION_TIMEOUT,
          'Add category query timed out after 30s'
        );
        if (error) {throw error;}
        await this.recordTempId(ctx, originalTempId, data?.id);
        break;
      }

      case 'edit_category':
        assertDbOk(
          await withTimeout(
            supabase.from('categories').update(payload.updates).eq('id', payload.category_id),
            OPERATION_TIMEOUT,
            'Edit category query timed out after 30s'
          ),
          'Editar categoria'
        );
        break;
      
      case 'delete_category':
        assertDbOk(
          await withTimeout(
            supabase.from('categories').delete().eq('id', payload.category_id),
            OPERATION_TIMEOUT,
            'Delete category query timed out after 30s'
          ),
          'Excluir categoria'
        );
        break;

      case 'logout':
        await supabase.auth.signOut();
        await offlineDatabase.clearAll();
        break;

      case 'credit_payment':
         await this.ensureClientId(operation, payload);
         await assertInvokeOk(
           await withTimeout(
             supabase.functions.invoke('atomic-pay-bill', { body: payload }),
             OPERATION_TIMEOUT,
             'Credit payment function invocation timed out after 30s'
           ),
           'Pagamento de fatura'
         );
         break;

      case 'add_fixed_transaction':
         if (isTempId(payload.id)) {delete payload.id;}
         // Operações antigas da tela de fixas foram enfileiradas com `start_date`,
         // mas a função exige `date` (falhavam sempre na validação)
         if (!payload.date && payload.start_date) {payload.date = payload.start_date;}
         await this.ensureClientId(operation, payload);
         await assertInvokeOk(
           await withTimeout(
             supabase.functions.invoke('atomic-create-fixed', { body: payload }),
             OPERATION_TIMEOUT,
             'Add fixed transaction function invocation timed out after 30s'
           ),
           'Criar transação fixa'
         );
         // A série real chega no sync-down; a cópia temporária da tela de fixas sai
         if (isTempId(operation.data?.id)) {
           await this.removeLocalTempCopy(operation.data.id as string);
         }
         break;

      case 'add_installments': {
        const { transactions, total_installments } = payload;
        if (!transactions || !Array.isArray(transactions)) {
          throw new Error('Invalid payload for add_installments');
        }

        // Resume from previous attempt if available
        const createdIds: string[] = payload.created_ids || [];
        let hasUpdates = false;
        // Uma chave por parcela: se a resposta da parcela i se perder, o retry não a duplica
        const installmentKeys = await this.ensureClientIdList(operation, payload, transactions.length);

        for (let i = 0; i < transactions.length; i++) {
          // Skip if already created
          if (i < createdIds.length) {continue;}

          const transaction = transactions[i];
          
          // ✅ Type-safe: Validar estrutura da transação
          if (!transaction || typeof transaction !== 'object') {
            logger.error('Invalid transaction in import operation');
            continue;
          }
          
          const installmentArgs = {
            p_user_id: user!.id,
            p_description: transaction.description as string,
            p_amount: transaction.amount as number,
            p_date: transaction.date as string,
            p_type: transaction.type as 'income' | 'expense',
            // o banco aceita NULL; o gerador de tipos do Supabase não expressa isso
            p_category_id: (transaction.category_id ?? null) as string,
            p_account_id: transaction.account_id as string,
            p_status: transaction.status as 'pending' | 'completed',
            p_invoice_month: transaction.invoice_month ?? undefined,
            p_invoice_month_overridden: (transaction as { invoice_month_overridden?: boolean }).invoice_month_overridden ?? false,
          };
          let { data: rpcData, error } = await withTimeout(
            supabase.rpc('atomic_create_transaction_idem', { ...installmentArgs, p_client_id: installmentKeys[i] }),
            OPERATION_TIMEOUT,
            `Add installment ${i} RPC timed out after 30s`
          );
          if (isMissingRpc(error)) {
            // Servidor ainda sem a migração 20261222000000: comportamento anterior
            logger.warn('atomic_create_transaction_idem indisponível no servidor; usando versão não idempotente');
            ({ data: rpcData, error } = await withTimeout(
              supabase.rpc('atomic_create_transaction', installmentArgs),
              OPERATION_TIMEOUT,
              `Add installment ${i} RPC timed out after 30s`
            ));
          }

          if (error) {throw error;}

          const record = rpcData && Array.isArray(rpcData) ? rpcData[0] as { transaction_id?: string; success?: boolean; error_message?: string } : null;

          if (!record || record.success === false) {
            throw new Error(record?.error_message || 'Erro ao criar transação parcelada no sync');
          }
          
          if(record.transaction_id) {
            createdIds.push(record.transaction_id);
            hasUpdates = true;
            
            // Save progress after each successful creation to ensure idempotency
            // If we crash, next time we skip this index
            await offlineQueue.updateData(operation.id, {
              ...payload,
              created_ids: createdIds
            });
          }
        }

        if (createdIds.length !== total_installments) {
          logger.error('Mismatch between offline installments created and expected', {
            expected: total_installments,
            created: createdIds.length,
          });
          throw new Error('Erro ao registrar metadados das parcelas no sync');
        }

        const parentId = createdIds[0];
        const updatePromises = createdIds.map((id, index) =>
          withTimeout(
            // eslint-disable-next-line no-restricted-syntax -- só metadados de parcelas após criação atômica; não altera valor/status
            supabase
              .from('transactions')
              .update({
                installments: total_installments,
                current_installment: index + 1,
                parent_transaction_id: parentId,
              })
              .eq('id', id),
            OPERATION_TIMEOUT,
            `Update installment metadata ${index} timed out after 30s`
          )
        );

        const updateResults = await Promise.all(updatePromises);
        const updateErrors = updateResults.filter(r => r.error);
        if (updateErrors.length > 0) {
          logger.error('Error updating installment metadata in sync:', updateErrors[0].error);
          throw updateErrors[0].error;
        }

        break;
      }

      case 'import_transactions': {
        const { transactions, replace_ids = [] } = payload;
        if (!transactions || !Array.isArray(transactions)) {
          throw new Error('Invalid payload for import_transactions');
        }

        if (replace_ids.length > 0) {
          // Se uma exclusão falhar, aborta ANTES de importar: importar por cima
          // de transações que deveriam ter sido substituídas gera duplicatas.
          // Repetir é seguro: a função trata "Transaction not found" como sucesso.
          for (const txId of replace_ids) {
            await assertInvokeOk(
              await withTimeout(
                supabase.functions.invoke('atomic-delete-transaction', {
                  body: { transaction_id: txId, scope: 'current' }
                }),
                OPERATION_TIMEOUT,
                `Delete replaced transaction ${txId} timed out after 30s`
              ),
              `Excluir transação substituída ${txId}`
            );
          }
        }

        const localCategories = await offlineDatabase.getCategories(user!.id);
        const categoryMap = new Map<string, string>(
          localCategories.map(cat => [cat.name, cat.id])
        );

        let successCount = 0;
        let failCount = 0;
        let serverFailCount = 0; // falhas que vale tentar de novo
        let serverIsIdempotent = true;
        const errors: string[] = [];
        // Uma chave por linha: reenviar a importação não duplica as linhas que já entraram
        const rowKeys = await this.ensureClientIdList(operation, payload, transactions.length);

        for (const [rowIndex, transaction] of transactions.entries()) {
          try {
            const category_id = transaction.category ? categoryMap.get(transaction.category) || null : null;

            if (transaction.category && !category_id) {
               logger.warn(`Category "${transaction.category}" not found locally. Skipping transaction import for "${transaction.description}".`);
               failCount++;
               errors.push(`Categoria "${transaction.category}" não encontrada ("${transaction.description}")`);
               continue;
            }

            const { data: rpcData, error } = await withTimeout(
              supabase.functions.invoke('atomic-transaction', {
                body: {
                  client_id: rowKeys[rowIndex],
                  transaction: {
                    description: transaction.description,
                    amount: transaction.amount,
                    date: transaction.date,
                    type: transaction.type,
                    category_id: category_id,
                    account_id: transaction.account_id,
                    status: transaction.status || 'completed',
                  }
                }
              }),
              OPERATION_TIMEOUT,
              `Import transaction invocation timed out after 30s`
            );

            if (error) {throw error;}

            const responseData = rpcData as { transaction?: { id: string }; replayed?: boolean };
            const transactionId = responseData?.transaction?.id;
            // A Edge Function nova sempre devolve `replayed`; a antiga ignora client_id
            if (typeof responseData?.replayed !== 'boolean') {serverIsIdempotent = false;}

            if (transactionId && (transaction.installments || transaction.current_installment || transaction.invoice_month)) {
               const updates: Record<string, unknown> = {};
               if (transaction.installments) {updates.installments = transaction.installments;}
               if (transaction.current_installment) {updates.current_installment = transaction.current_installment;}
               if (transaction.invoice_month) {
                 updates.invoice_month = transaction.invoice_month;
                 updates.invoice_month_overridden = true;
               }
               const { error: metaError } = await withTimeout(
                 // eslint-disable-next-line no-restricted-syntax -- só metadados da importação após criação atômica; não altera valor/status
                 supabase.from('transactions').update(updates).eq('id', transactionId),
                 OPERATION_TIMEOUT,
                 `Import metadata update timed out after 30s`
               );
               // A transação já foi criada: não relançar (reenviar duplicaria), mas não esconder.
               if (metaError) {
                 logger.error(`Transação "${transaction.description}" importada sem parcela/fatura: ${metaError.message}`);
                 errors.push(`Metadados de "${transaction.description}": ${metaError.message}`);
               }
            }
            successCount++;
          } catch (err: unknown) {
            const { message } = handleError(err);
            logger.error(`Failed to import transaction "${transaction.description}": ${message}`);
            failCount++;
            serverFailCount++;
            errors.push(message);
          }
        }

        if (successCount === 0 && failCount > 0) {
          throw new Error(`Todas as ${failCount} transações falharam na importação. Erros: ${errors.slice(0, 3).join(', ')}`);
        }

        // Servidor idempotente: relançar faz a fila tentar só o que falhou de novo
        // (as linhas que já entraram voltam como "replayed", sem duplicar).
        if (serverFailCount > 0 && serverIsIdempotent) {
          throw new Error(
            `Importação: ${serverFailCount} linha(s) falharam e serão tentadas de novo. ` +
            `${errors.slice(0, 2).join('; ').substring(0, 200)}`
          );
        }

        if (failCount > 0 || errors.length > 0) {
          logger.warn(`Importação parcial: ${successCount} sucessos, ${failCount} falhas.`, errors);
          // Servidor sem idempotência: relançar reimportaria as que passaram (duplicatas).
          toast.warning(
            `Importação sincronizada com problemas: ${successCount} ok, ${failCount} falharam. ` +
            `${errors.slice(0, 2).join('; ').substring(0, 200)}`,
            { duration: 15000 }
          );
        }
        break;
      }
      
      case 'import_categories': {
        const { categories } = payload;
        if (!categories || !Array.isArray(categories)) {
          throw new Error('Invalid payload for import_categories');
        }

        let successCount = 0;
        for (const category of categories) {
          try {
            const { error } = await withTimeout(
              supabase
                .from('categories')
                .insert({
                  ...category,
                  user_id: user!.id,
                }),
              OPERATION_TIMEOUT,
              `Import category "${category.name}" timed out after 30s`
            );

            if (error) {throw error;}
            successCount++;
          } catch (err) {
            logger.warn(`Failed to import category "${category.name}":`, err);
            // Continue com próximas categorias em vez de falhar toda a operação
          }
        }

        if (successCount === 0) {
          throw new Error('Nenhuma categoria foi importada com sucesso');
        }

        logger.info(`Successfully imported ${successCount}/${categories.length} categories`);
        break;
      }

      case 'import_accounts': {
        const { accounts } = payload;
        if (!accounts || !Array.isArray(accounts)) {
          throw new Error('Invalid payload for import_accounts');
        }

        let successCount = 0;
        const createdAccounts: Account[] = [];

        for (const account of accounts) {
          try {
            const { data, error } = await withTimeout(
              supabase
                .from('accounts')
                .insert({
                  ...account,
                  user_id: user!.id,
                })
                .select()
                .single(),
              OPERATION_TIMEOUT,
              `Import account "${account.name}" timed out after 30s`
            );

            if (error) {throw error;}
            if (data) {createdAccounts.push(data as unknown as Account);}
            successCount++;
          } catch (err) {
            logger.warn(`Failed to import account "${account.name}":`, err);
            // Continue com próximas contas em vez de falhar toda a operação
          }
        }

        // Create Initial Balance Transactions for imported accounts
        if (createdAccounts.length > 0) {
            const initialBalanceTransactions = createdAccounts
                .filter(acc => acc.balance !== 0)
                .map(acc => {
                    const isIncome = acc.balance > 0;
                    const amount = Math.abs(acc.balance);
                    return {
                        user_id: user!.id,
                        description: 'Saldo Inicial',
                        amount: isIncome ? amount : -amount,
                        date: toLocalDateString(new Date()),
                        type: isIncome ? 'income' : 'expense',
                        account_id: acc.id,
                        status: 'completed',
                        category_id: null
                    };
                });
            
            if (initialBalanceTransactions.length > 0) {
                const { error: txError } = await withTimeout(
                  // eslint-disable-next-line no-restricted-syntax -- histórico de Saldo Inicial de contas importadas, criadas já com esse saldo
                  supabase
                    .from('transactions')
                    .insert(initialBalanceTransactions as TablesInsert<'transactions'>[]),
                  OPERATION_TIMEOUT,
                  'Create initial balance transactions timed out after 30s'
                );
                
                if (txError) {
                    logger.error('Failed to create initial balance transactions for imported accounts in sync', txError);
                    toast.warning(
                      `Contas importadas, mas o "Saldo Inicial" não foi registrado (${txError.message}). Confira os saldos.`,
                      { duration: 15000 }
                    );
                }
            }
        }

        if (successCount === 0) {
          throw new Error('Nenhuma conta foi importada com sucesso');
        }

        logger.info(`Successfully imported ${successCount}/${accounts.length} accounts`);
        break;
      }

      case 'clear_all_data':
        await withTimeout(
          // eslint-disable-next-line no-restricted-syntax -- limpar todos os dados: contas também são apagadas, não sobra saldo a manter
          supabase.from("transactions").delete().eq("user_id", user!.id),
          OPERATION_TIMEOUT,
          'Clear transactions timed out after 30s'
        );
        await withTimeout(
          supabase.from("accounts").delete().eq("user_id", user!.id),
          OPERATION_TIMEOUT,
          'Clear accounts timed out after 30s'
        );
        await withTimeout(
          supabase.from("categories").delete().eq("user_id", user!.id),
          OPERATION_TIMEOUT,
          'Clear categories timed out after 30s'
        );
        break;

      default:
        // Falhar (e manter na fila) em vez de descartar: antes, tipos sem tratamento
        // eram removidos da fila como se tivessem sido sincronizados.
        throw new Error(`Tipo de operação offline sem tratamento no sync: ${operation.type}`);
    }
  }

  /**
   * Clean up all sync resources and abort any ongoing operations
   */
  public cleanup(): void {
    logger.info('Cleaning up offline sync manager resources');
    
    // Abort any ongoing sync
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }

    // Clear all operation locks
    this.operationLocks.clear();
    
    // Reset sync lock (isSyncing and syncPromise are derived from this)
    this.lockPromise = null;
    this.lockResolver = null;

    logger.info('Offline sync manager cleanup completed');
  }

  /**
   * Get current sync status and statistics
   */
  public getStatus(): {
    isSyncing: boolean;
    activeLocks: number;
    hasAbortController: boolean;
  } {
    return {
      isSyncing: this.isSyncing,
      activeLocks: this.operationLocks.size,
      hasAbortController: this.abortController !== null,
    };
  }

  /**
   * Force abort current sync operation
   */
  public abortSync(): void {
    if (this.abortController) {
      logger.warn('Force aborting sync operation');
      this.abortController.abort();
    }
  }
}

export const offlineSync = new OfflineSyncManager();