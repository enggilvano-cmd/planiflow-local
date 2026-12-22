import { offlineQueue, type QueuedOperation } from './offlineQueue';
import { offlineDatabase } from './offlineDatabase';
import { supabase } from '@/integrations/supabase/client';
import { logger } from './logger';
import { getErrorMessage, handleError } from './errorUtils';
import { withTimeout } from './timeout';
import type { Account, Category, TransactionDTO } from '@/types';
import { toast } from 'sonner';
import { queryClient, queryKeys } from './queryClient';
import { getMonthsAgoUTC } from './timezone';
import { offlineSyncRateLimiter } from './rateLimiter';
import {
  DeferredOperationError,
  PermanentSyncError,
  TEMP_ID_PREFIX,
  isTempIdValue,
  resolveTempIds,
  type SyncContext,
  type SyncPayload,
} from './sync/syncShared';
import { SYNC_HANDLERS } from './sync/handlers';

/**
 * Gerenciador da fila offline: trava de sincronização, circuit breaker,
 * ordem e novas tentativas, resolução de IDs temporários e sync-down.
 * O que cada tipo de operação faz no servidor fica em ./sync/handlers.
 */

const MAX_RETRIES = 5;
const SYNC_MONTHS = 12; // Aligned with useTransactions.tsx (1 year history)
const SYNC_TIMEOUT = 300000; // 5 minutes timeout per sync operation
const OPERATION_LOCK_TIMEOUT = 60000; // 1 minute timeout per individual operation
const CIRCUIT_BREAKER_THRESHOLD = 5; // Failures before opening circuit
const CIRCUIT_BREAKER_TIMEOUT = 60000; // 1 minute before retry
// Cópias temporárias mais novas que isto não são varridas (podem ter sido
// gravadas no IndexedDB um instante antes de a criação entrar na fila)
const TEMP_RECORD_MIN_AGE_MS = 2 * 60 * 1000;

const CREATE_TYPES_WITH_TEMP_ID = new Set(['transaction', 'add_account', 'add_category']);
const DELETE_TYPES = new Set(['delete', 'delete_account', 'delete_category']);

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

    const handler = SYNC_HANDLERS[operation.type];
    if (!handler) {
      // Falhar (e manter na fila) em vez de descartar: antes, tipos sem tratamento
      // eram removidos da fila como se tivessem sido sincronizados.
      throw new Error(`Tipo de operação offline sem tratamento no sync: ${operation.type}`);
    }
    await handler({ operation, payload, userId: user?.id ?? '', ctx, originalTempId });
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