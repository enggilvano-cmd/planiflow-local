import type { QueryClient } from '@tanstack/react-query';
import { logger } from './logger';

/**
 * Query Invalidation Helper - Priority 2
 * 
 * Centraliza a lógica de invalidação de queries para reduzir duplicação
 * e garantir consistência em todo o código.
 * 
 * Problemas resolvidos:
 * - Código duplicado em múltiplos hooks (9+ locais)
 * - Invalidações inconsistentes
 * - Race conditions durante invalidações simultâneas
 * - Dificuldade em debug de cache issues
 */

export interface InvalidationOptions {
  /**
   * Se true, aguarda as queries serem refetchadas
   * @default false
   */
  refetch?: boolean;
  
  /**
   * Se true, força refetch mesmo se a query estiver atualizada
   * @default false
   */
  force?: boolean;
  
  /**
   * Delay em ms antes de invalidar (útil para debounce)
   * @default 0
   */
  delay?: number;
  
  /**
   * Se true, não loga a invalidação (para operações batch)
   * @default false
   */
  silent?: boolean;

  /**
   * Se true, invalida queries exatas. Se false, invalida por prefixo
   * @default false
   */
  exact?: boolean;
}

export interface BatchInvalidationOptions extends InvalidationOptions {
  /**
   * Se true, invalida em paralelo. Se false, invalida sequencialmente
   * @default true
   */
  parallel?: boolean;
}

/**
 * Helper principal para invalidação de queries
 */
export class QueryInvalidationHelper {
  private pendingInvalidations = new Map<string, { promise: Promise<void>; rerun: boolean }>();

  constructor(private _queryClient: QueryClient) {}

  /**
   * Getter para acessar o queryClient (necessário para operações diretas)
   */
  get queryClientInstance(): QueryClient {
    return this._queryClient;
  }

  /**
   * Alias para compatibilidade (alguns hooks usam .queryClient em vez de .queryClientInstance)
   */
  get queryClient(): QueryClient {
    return this._queryClient;
  }

  /**
   * Invalida uma única query
   */
  async invalidate(
    queryKey: readonly unknown[],
    options: InvalidationOptions = {}
  ): Promise<void> {
    const {
      refetch = false,
      force = false,
      delay = 0,
      silent = false,
      exact = false
    } = options;

    const keyString = JSON.stringify(queryKey);

    // Já há uma invalidação desta chave em andamento: NÃO descartar o pedido.
    // A mudança que gerou este pedido pode ter acontecido depois de a recarga
    // em andamento começar (dados velhos). Marca para rodar mais UMA vez ao
    // final — vários pedidos durante a recarga viram uma única repetição.
    const pending = this.pendingInvalidations.get(keyString);
    if (pending) {
      pending.rerun = true;
      if (!silent) {
        logger.debug('Invalidation already running; will rerun once after it:', queryKey);
      }
      return pending.promise;
    }

    const entry: { promise: Promise<void>; rerun: boolean } = { promise: Promise.resolve(), rerun: false };
    entry.promise = (async () => {
      try {
        if (delay > 0) {
          await new Promise(resolve => setTimeout(resolve, delay));
        }
        do {
          entry.rerun = false;
          if (!silent) {
            logger.debug('Invalidating query:', queryKey);
          }
          // Uma única chamada: invalidateQueries já recarrega as consultas
          // conforme refetchType (antes havia um refetchQueries extra = busca dupla).
          // 'active': só o que está na tela; as demais ficam desatualizadas e
          // recarregam ao voltar a ser exibidas (refetchOnMount).
          await this._queryClient.invalidateQueries({
            queryKey: queryKey as unknown[],
            exact,
            refetchType: force ? 'all' : refetch ? 'active' : 'none',
          });
        } while (entry.rerun);
      } finally {
        this.pendingInvalidations.delete(keyString);
      }
    })();
    this.pendingInvalidations.set(keyString, entry);
    return entry.promise;
  }

  /**
   * Invalida múltiplas queries em batch
   */
  async invalidateMultiple(
    queryKeys: readonly (readonly unknown[])[],
    options: BatchInvalidationOptions = {}
  ): Promise<void> {
    const { parallel = true, silent = true, ...invalidationOptions } = options;

    if (!silent) {
      logger.debug(`Invalidating ${queryKeys.length} queries in batch (${parallel ? 'parallel' : 'sequential'})`);
    }

    if (parallel) {
      await Promise.all(
        queryKeys.map(key => 
          this.invalidate(key, { ...invalidationOptions, silent: true })
        )
      );
    } else {
      for (const key of queryKeys) {
        await this.invalidate(key, { ...invalidationOptions, silent: true });
      }
    }

    if (!silent) {
      logger.debug('Batch invalidation complete');
    }
  }

  /**
   * Invalida todas as queries que correspondem a um prefixo
   */
  async invalidateByPrefix(
    prefix: readonly unknown[],
    options: InvalidationOptions = {}
  ): Promise<void> {
    const { silent = false, ...otherOptions } = options;

    if (!silent) {
      logger.debug('Invalidating queries by prefix:', prefix);
    }

    return this.invalidate(prefix, { ...otherOptions, exact: false, silent });
  }

  /**
   * Refetch queries com delay (padrão usado no código atual)
   */
  refetchWithDelay(
    queryKeys: readonly (readonly unknown[])[],
    delay: number = 10
  ): void {
    setTimeout(() => {
      queryKeys.forEach(key => {
        void this._queryClient.refetchQueries({ queryKey: key as unknown[] });
      });
    }, delay);
  }

  /**
   * Remove uma query do cache completamente
   */
  remove(queryKey: readonly unknown[], options: { silent?: boolean } = {}): void {
    const { silent = false } = options;

    if (!silent) {
      logger.debug('Removing query from cache:', queryKey);
    }

    this._queryClient.removeQueries({ queryKey: queryKey as unknown[] });
  }

  /**
   * Reseta todas as queries (útil para logout)
   */
  async resetAll(options: { silent?: boolean } = {}): Promise<void> {
    const { silent = false } = options;

    if (!silent) {
      logger.info('Resetting all queries');
    }

    await this._queryClient.resetQueries();
  }

  /**
   * Cancela queries em execução
   */
  async cancelQueries(queryKey: readonly unknown[]): Promise<void> {
    logger.debug('Cancelling queries:', queryKey);
    await this._queryClient.cancelQueries({ queryKey: queryKey as unknown[] });
  }

  /**
   * Utilitário: invalida queries relacionadas a transações
   */
  async invalidateTransactionQueries(options: InvalidationOptions = {}): Promise<void> {
    await this.invalidateMultiple(
      [
        ['transactions'],
        ['accounts'],
        ['dashboard']
      ],
      { ...options, parallel: true }
    );
  }

  /**
   * Utilitário: invalida queries relacionadas a contas
   */
  async invalidateAccountQueries(options: InvalidationOptions = {}): Promise<void> {
    await this.invalidateMultiple(
      [
        ['accounts'],
        ['transactions'],
        ['dashboard']
      ],
      { ...options, parallel: true }
    );
  }

  /**
   * Utilitário: invalida queries relacionadas a categorias
   */
  async invalidateCategoryQueries(options: InvalidationOptions = {}): Promise<void> {
    await this.invalidateMultiple(
      [
        ['categories'],
        ['transactions']
      ],
      { ...options, parallel: true }
    );
  }

  /**
   * Utilitário: invalida todas as queries do dashboard
   */
  async invalidateDashboard(options: InvalidationOptions = {}): Promise<void> {
    await this.invalidateByPrefix(['dashboard'], options);
  }

  /**
   * Debug: mostra estatísticas de invalidações pendentes
   */
  getStats() {
    return {
      pendingInvalidations: this.pendingInvalidations.size,
      activeQueries: this._queryClient.getQueryCache().getAll().length,
      queries: this._queryClient.getQueryCache().getAll().map(q => ({
        queryKey: q.queryKey,
        state: q.state.status,
        dataUpdatedAt: q.state.dataUpdatedAt,
        stale: q.isStale()
      }))
    };
  }
}

/**
 * Cria uma instância do helper (será exportada e reutilizada)
 */
export function createQueryInvalidationHelper(queryClient: QueryClient): QueryInvalidationHelper {
  return new QueryInvalidationHelper(queryClient);
}

/**
 * Hook personalizado para usar o helper em componentes React
 */
export function useQueryInvalidation(queryClient: QueryClient): QueryInvalidationHelper {
  // Cria instância única por queryClient
  return new QueryInvalidationHelper(queryClient);
}
