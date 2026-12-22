import { useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useAccounts } from '@/hooks/queries/useAccounts';
import { useCategories } from '@/hooks/useCategories';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useQueryInvalidation } from '@/hooks/useQueryInvalidation';
import type { Transaction} from '@/types';
import { TransactionDTO } from '@/types';
import { logger } from '@/lib/logger';
import { queryKeys } from '@/lib/queryClient';
import { createDateFromString, toLocalDateString } from '@/lib/dateUtils';
import { addTransactionSchema, editTransactionBaseSchema } from '@/lib/validationSchemas';
import { z } from 'zod';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { offlineDatabase } from '@/lib/offlineDatabase';
import { performanceMonitor } from '@/lib/performanceMonitor';

interface UseTransactionsParams {
  page?: number;
  pageSize?: number | null; // null = todas as transações
  search?: string;
  type?: 'income' | 'expense' | 'transfer' | 'all';
  accountId?: string;
  categoryId?: string;
  status?: 'pending' | 'completed' | 'all';
  accountType?: 'checking' | 'savings' | 'credit' | 'investment' | 'meal_voucher' | 'all';
  isFixed?: 'true' | 'false' | 'all';
  isProvision?: 'true' | 'false' | 'all';
  invoiceMonth?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: 'date' | 'amount';
  sortOrder?: 'asc' | 'desc';
  enabled?: boolean;
}

interface AddTransactionParams {
  description: string;
  amount: number;
  date: Date;
  type: 'income' | 'expense' | 'transfer';
  category_id: string;
  account_id: string;
  status: 'pending' | 'completed';
  invoiceMonth?: string;
}

interface EditTransactionParams {
  id: string;
  updates: Partial<Transaction>;
  scope?: 'current' | 'all';
}

interface DeleteTransactionParams {
  id: string;
  scope?: 'current' | 'all';
}

interface TransactionWithRelations extends Transaction {
  category?: {
    id: string;
    name: string;
    type: 'income' | 'expense' | 'both';
    color: string;
  };
  account?: {
    id: string;
    name: string;
    type: 'checking' | 'savings' | 'credit' | 'investment' | 'meal_voucher';
    color: string;
  };
  to_account?: {
    id: string;
    name: string;
    type: 'checking' | 'savings' | 'credit' | 'investment' | 'meal_voucher';
    color: string;
  };
}

const EMPTY_LIST: never[] = [];

type RelationSource = { id: string; name: string; type?: string; color?: string };

/**
 * Preenche category/account/to_account que vieram vazios (carga completa sem
 * junções) a partir das listas em memória. Linhas que já trazem as relações
 * (listas paginadas, modo offline) ficam como estão.
 */
export function hydrateRelations<T extends { category_id?: string | null; account_id?: string | null; to_account_id?: string | null; category?: unknown; account?: unknown; to_account?: unknown }>(
  rows: T[] | undefined,
  accounts: RelationSource[],
  categories: RelationSource[]
): T[] {
  if (!rows || rows.length === 0) {return rows ?? (EMPTY_LIST as T[]);}
  if (rows.every((r) => r.account !== undefined || !r.account_id)) {return rows;}
  const pick = (s?: RelationSource) => (s ? { id: s.id, name: s.name, type: s.type, color: s.color } : undefined);
  const accById = new Map(accounts.map((a) => [a.id, a]));
  const catById = new Map(categories.map((c) => [c.id, c]));
  return rows.map((r) => ({
    ...r,
    category: r.category ?? (r.category_id ? pick(catById.get(r.category_id)) : undefined),
    account: r.account ?? (r.account_id ? pick(accById.get(r.account_id)) : undefined),
    to_account: r.to_account ?? (r.to_account_id ? pick(accById.get(r.to_account_id)) : undefined),
  }));
}

export function useTransactions(params: UseTransactionsParams = {}) {
  const {
    page = 0,
    pageSize = 50,
    search = '',
    type = 'all',
    accountId = 'all',
    categoryId = 'all',
    status = 'all',
    accountType = 'all',
    isFixed = 'all',
    isProvision = 'all',
    invoiceMonth = 'all',
    dateFrom,
    dateTo,
    sortBy = 'date',
    sortOrder = 'desc',
    enabled = true
  } = params;
  const { user } = useAuth();
  const { invalidateTransactions, invalidateCategories } = useQueryInvalidation();
  const isOnline = useOnlineStatus();
  const queryClient = useQueryClient();
  // Listas em memória para montar as relações da carga completa (cache do React Query)
  const { accounts: accountsList } = useAccounts();
  const { categories: categoriesList } = useCategories();

  // ⚠️ TECHNICAL DEBT: Filter Logic Duplication
  // Esta lógica de filtro está duplicada entre:
  // 1. Frontend (JS) - filterTransactionsInMemory() aqui
  // 2. Backend (SQL) - Query builder no Supabase abaixo
  // 
  // PROBLEMA: Se alterar um filtro (ex: lógica de is_fixed), precisa alterar em 2 lugares
  // SOLUÇÃO FUTURA:
  // - Opção 1: Usar RPC function no Supabase que aceita filtros como JSON
  // - Opção 2: Criar DSL (Domain Specific Language) compartilhado
  // - Opção 3: Migrar filtros complexos para Views materializadas
  // 
  // Por enquanto: Manter comentários sincronizados entre ambos
  
      // Helper para filtrar transações em memória (usado offline)
  const filterTransactionsInMemory = async (transactions: Transaction[]) => {
    // Carregar contas e categorias para enriquecer dados e filtrar por tipo de conta
    const accounts = await offlineDatabase.getAccounts(user!.id);
    const categories = await offlineDatabase.getCategories(user!.id);
    
    const accountMap = new Map(accounts.map(a => [a.id, a]));
    const categoryMap = new Map(categories.map(c => [c.id, c]));

    return transactions.filter(t => {
      // Excluir apenas o PAI das transações fixas (mantém as filhas)
      if (t.is_fixed && !t.parent_transaction_id) {return false;}

      // Excluir transações de Saldo Inicial
      if (t.description === 'Saldo Inicial') {return false;}

      // Search
      if (search) {
        const searchLower = search.toLowerCase();
        const cleanSearchVal = search.replace(',', '.');
        
        const matchesDescription = t.description.toLowerCase().includes(searchLower);
        
        let matchesAmount = false;
        // Fix: Improved logic for sign handling
        // 1. If explicit '+' is used, strip it and ensure amount is positive
        // 2. If explicit '-' is used, 'includes' works naturally for negatives
        // 3. If no sign, 'includes' works naturally for both (as substring)
        
        if (search.includes('+')) {
            const valWithoutPlus = cleanSearchVal.replace('+', '').trim();
            // Check if amount is positive AND contains the number
            matchesAmount = t.amount >= 0 && t.amount.toFixed(2).includes(valWithoutPlus);
        } else {
            // Standard check (finds "50" in "-50.00" and "50.00")
            matchesAmount = t.amount.toFixed(2).includes(cleanSearchVal) || t.amount.toString().includes(cleanSearchVal);
        }
        
        if (!matchesDescription && !matchesAmount) {return false;}
      }

      // Type
      if (type !== 'all') {
        if (type === 'transfer') {
          // Incluir todas as transações de transferência
          if (t.type !== 'transfer') {return false;}
        } else {
          // Excluir transferências
          if (t.type !== type) {return false;} // (transferências já ficam de fora aqui)
          
          // Excluir transações vinculadas (parte de transferência/pagamento)
          if (t.linked_transaction_id) {return false;}
          if (t.to_account_id) {return false;}
        }
      }

      // Account
      if (accountId !== 'all' && t.account_id !== accountId) {return false;}

      // Category
      if (categoryId !== 'all' && t.category_id !== categoryId) {return false;}

      // Status
      if (status !== 'all' && t.status !== status) {return false;}

      // Is Fixed
      if (isFixed !== 'all') {
        const isFixedBool = isFixed === 'true';
        if (!!t.is_fixed !== isFixedBool) {return false;}
      }

      // Is Provision
      if (isProvision !== 'all') {
        const isProvisionBool = isProvision === 'true';
        if (!!t.is_provision !== isProvisionBool) {return false;}
      }

      // Invoice Month
      if (invoiceMonth !== 'all' && t.invoice_month !== invoiceMonth) {return false;}

      // Date Range
      // t.date pode ser Date (cache offline): comparar como texto YYYY-MM-DD.
      // Antes, Date < string virava NaN e o filtro de período nunca filtrava.
      if (dateFrom || dateTo) {
        const tDate = toLocalDateString(t.date);
        if (dateFrom && tDate < dateFrom) {return false;}
        if (dateTo && tDate > dateTo) {return false;}
      }

      // Account Type
      if (accountType !== 'all') {
        const acc = accountMap.get(t.account_id);
        if (!acc || acc.type !== accountType) {return false;}
      }

      return true;
    }).map(t => ({
      ...t,
      date: createDateFromString(t.date),
      category: t.category_id ? categoryMap.get(t.category_id) : undefined,
      account: accountMap.get(t.account_id),
      to_account: t.to_account_id ? accountMap.get(t.to_account_id) : undefined,
    })) as TransactionWithRelations[];
  };

  // Query for total count with filters
  const countQuery = useQuery({
    queryKey: [...queryKeys.transactions(), 'count', search, type, accountId, categoryId, status, accountType, isFixed, isProvision, invoiceMonth, dateFrom, dateTo, isOnline],
    queryFn: async () => {
      if (!user) {return 0;}

      if (!isOnline) {
        // ⚠️ PERFORMANCE CONCERN: Offline Memory Usage
        // Atualmente carrega TODOS os dados (12 meses) para RAM para fazer count
        // 
        // PROBLEMA: Pode causar:
        // - Consumo alto de memória (10k+ transações = 5-10MB)
        // - Lentidão em dispositivos com pouca RAM
        // - Travamento em datasets muito grandes
        // 
        // SOLUÇÃO FUTURA (Planejamento):
        // - Implementar COUNT direto no IndexedDB usando índices
        // - Criar índices compostos para cada combinação de filtro comum
        // - Usar Web Workers para processar filtros em thread separada
        // - Implementar paginação virtual (windowing) com react-window
        // 
        // Por enquanto: Aceitar limitação de 12 meses offline
        const allTransactions = await offlineDatabase.getTransactions(user.id, 12); // Busca 1 ano offline
        const filtered = await filterTransactionsInMemory(allTransactions);
        return filtered.length;
      }

      let query = supabase
        .from('transactions')
        // accounts:account_id — transactions tem 2 FKs para accounts (account_id e to_account_id);
        // sem indicar qual, o PostgREST recusa e, em modo head, a contagem voltava 0.
        .select(accountType !== 'all' ? 'id, accounts:account_id!inner(type)' : 'id', { count: 'exact', head: true })
        .eq('user_id', user.id)
        // Excluir apenas o PAI das transações fixas (mantém as filhas)
        .or('parent_transaction_id.not.is.null,is_fixed.neq.true,is_fixed.is.null')
        // Excluir transações de Saldo Inicial
        .neq('description', 'Saldo Inicial');

      // Apply filters
      if (search) {
        const cleanSearch = search.replace(/"/g, '');
        const searchAmountStr = search.replace(',', '.');
        const searchAmount = parseFloat(searchAmountStr);
        
        if (!isNaN(searchAmount)) {
          const hasPlus = search.includes('+');
          const hasMinus = search.includes('-');
          
          if (hasPlus) {
             const positiveAmount = Math.abs(searchAmount);
             query = query.or(`description.ilike."%${cleanSearch}%",amount.eq.${positiveAmount}`);
          } else if (hasMinus) {
             query = query.or(`description.ilike."%${cleanSearch}%",amount.eq.${searchAmount}`);
          } else {
             const absAmount = Math.abs(searchAmount);
             query = query.or(`description.ilike."%${cleanSearch}%",amount.eq.${absAmount},amount.eq.${-absAmount}`);
          }
        } else {
          query = query.ilike('description', `%${cleanSearch}%`);
        }
      }

      if (type !== 'all') {
        if (type === 'transfer') {
          // Incluir todas as transações de transferência
          query = query.eq('type', 'transfer');
        } else {
          // Excluir transferências
          query = query.eq('type', type)
            .neq('type', 'transfer')
            .is('linked_transaction_id', null)
            .is('to_account_id', null);
        }
      }

      if (accountId !== 'all') {
        query = query.eq('account_id', accountId);
      }

      if (categoryId !== 'all') {
        query = query.eq('category_id', categoryId);
      }

      if (status !== 'all') {
        query = query.eq('status', status);
      }

      if (isFixed !== 'all') {
        query = query.eq('is_fixed', isFixed === 'true');
      }

      if (isProvision !== 'all') {
        query = query.eq('is_provision', isProvision === 'true');
      }

      if (invoiceMonth !== 'all') {
        query = query.eq('invoice_month', invoiceMonth);
      }

      if (dateFrom) {
        query = query.gte('date', dateFrom);
      }

      if (dateTo) {
        query = query.lte('date', dateTo);
      }

      if (accountType !== 'all') {
        query = query.eq('accounts.type', accountType);
      }

      const { count, error } = await query;

      if (error) {throw error;}
      // Em modo head o PostgREST não devolve corpo: um erro chega como count null.
      // Tratar como falha (em vez de mostrar 0 silenciosamente).
      if (count === null) {
        throw new Error('Falha ao contar transações (resposta sem contagem)');
      }
      return count;
    },
    enabled: !!user,
    // Count caching: longer for count queries as they change less frequently
    staleTime: search || type !== 'all' || accountId !== 'all' ? 15000 : 60000, // 15s for filtered, 1min for unfiltered
    gcTime: 300000, // 5 minutes
    // Use previous data while fetching new count
    placeholderData: (previousData) => previousData,
    // Network optimizations
    refetchOnWindowFocus: false, // Count doesn't need frequent updates
    refetchOnMount: true,
  });

  // Query for paginated data with filters
  const query = useQuery({
    queryKey: [...queryKeys.transactions(), page, pageSize, search, type, accountId, categoryId, status, accountType, isFixed, isProvision, invoiceMonth, dateFrom, dateTo, sortBy, sortOrder, isOnline],
    queryFn: async () => {
      if (!user) {return [];}

      if (!isOnline) {
        // Use optimized offline database with performance tracking
        // 
        // ⚠️ NOTA: IndexedDB tem limitações de performance:
        // - Sem suporte nativo para GROUP BY, HAVING, agregações complexas
        // - Filtros complexos precisam ser feitos em memória
        // - Sorting é feito pela API do IndexedDB mas limitado
        // 
        // Por isso usamos híbrido: IndexedDB + filtros em JS
        const startTime = performance.now();
        const allTransactions = await offlineDatabase.getTransactions(
          user.id, 
          12,
          {
            limit: pageSize || undefined,
            offset: pageSize ? page * pageSize : 0,
            sortBy: sortBy,
            sortOrder: sortOrder
          }
        );
        performanceMonitor.trackQuery('offline-transactions', startTime);
        let filtered = await filterTransactionsInMemory(allTransactions);

        // Sort
        filtered.sort((a, b) => {
          if (sortBy === 'date') {
            const dateA = new Date(a.date).getTime();
            const dateB = new Date(b.date).getTime();
            return sortOrder === 'asc' ? dateA - dateB : dateB - dateA;
          } else {
            return sortOrder === 'asc' ? a.amount - b.amount : b.amount - a.amount;
          }
        });

        // Pagination
        if (pageSize !== null) {
          const from = page * pageSize;
          const to = from + pageSize;
          filtered = filtered.slice(from, to);
        }

        return filtered;
      }

      // Carga COMPLETA (pageSize null: Dashboard/Analytics/totais): linhas enxutas,
      // sem junções. Categoria/conta são montadas no aparelho a partir das listas
      // já em memória (ver hydrateRelations). Medido: 2,7 MB -> 1,9 MB e ~1/3
      // menos tempo de servidor para 3.290 linhas. As listas paginadas mantêm as
      // junções (inclui linked_transactions, usada na lista de transferências).
      const LEAN_SELECT = `
            id, description, amount, date, type, status, category_id, account_id,
            to_account_id, installments, current_installment, parent_transaction_id,
            linked_transaction_id, is_fixed, is_provision, invoice_month,
            invoice_month_overridden, created_at, updated_at
            ${accountType !== 'all' ? ', accounts:account_id!inner(type)' : ''}`;

      const buildQuery = () => {
        let query = supabase
          .from('transactions')
          .select(pageSize === null ? LEAN_SELECT : `
            id,
            description,
            amount,
            date,
            type,
            status,
            category_id,
            account_id,
            to_account_id,
            installments,
            current_installment,
            parent_transaction_id,
            linked_transaction_id,
            is_fixed,
            is_provision,
            invoice_month,
            invoice_month_overridden,
            created_at,
            updated_at,
            categories:category_id (
              id,
              name,
              type,
              color
            ),
            accounts:account_id${accountType !== 'all' ? '!inner' : ''} (
              id,
              name,
              type,
              color
            ),
            to_accounts:to_account_id (
              id,
              name,
              type,
              color
            ),
            linked_transactions:linked_transaction_id (
              account_id,
              accounts:account_id (
                id,
                name,
                type,
                color
              )
            )
          `)
          .eq('user_id', user.id)
          // Excluir apenas o PAI das transações fixas (mantém as filhas)
          .or('parent_transaction_id.not.is.null,is_fixed.neq.true,is_fixed.is.null')
          // Excluir transações de Saldo Inicial
          .neq('description', 'Saldo Inicial');

        // Apply filters
        if (search) {
          const cleanSearch = search.replace(/"/g, '');
          const searchAmountStr = search.replace(',', '.');
          const searchAmount = parseFloat(searchAmountStr);
          
          if (!isNaN(searchAmount)) {
            const hasPlus = search.includes('+');
            const hasMinus = search.includes('-');
            
            if (hasPlus) {
               const positiveAmount = Math.abs(searchAmount);
               query = query.or(`description.ilike."%${cleanSearch}%",amount.eq.${positiveAmount}`);
            } else if (hasMinus) {
               query = query.or(`description.ilike."%${cleanSearch}%",amount.eq.${searchAmount}`);
            } else {
               const absAmount = Math.abs(searchAmount);
               query = query.or(`description.ilike."%${cleanSearch}%",amount.eq.${absAmount},amount.eq.${-absAmount}`);
            }
          } else {
            query = query.ilike('description', `%${cleanSearch}%`);
          }
        }

        if (type !== 'all') {
          if (type === 'transfer') {
            // Incluir todas as transações de transferência
            query = query.eq('type', 'transfer');
          } else {
            // Excluir transferências
            query = query.eq('type', type)
              .neq('type', 'transfer')
              .is('linked_transaction_id', null)
              .is('to_account_id', null);
          }
        }

        if (accountId !== 'all') {
          query = query.eq('account_id', accountId);
        }

        if (categoryId !== 'all') {
          query = query.eq('category_id', categoryId);
        }

        if (status !== 'all') {
          query = query.eq('status', status);
        }

        if (isFixed !== 'all') {
          query = query.eq('is_fixed', isFixed === 'true');
        }

        if (isProvision !== 'all') {
          query = query.eq('is_provision', isProvision === 'true');
        }

        if (invoiceMonth !== 'all') {
          query = query.eq('invoice_month', invoiceMonth);
        }

        if (dateFrom) {
          query = query.gte('date', dateFrom);
        }

        if (dateTo) {
          query = query.lte('date', dateTo);
        }

        // ✅ Server-side filter for accountType (optimized with INNER JOIN)
        if (accountType !== 'all') {
          query = query.eq('accounts.type', accountType);
        }

        // Apply sorting
        const ascending = sortOrder === 'asc';
        if (sortBy === 'date') {
          query = query.order('date', { ascending }).order('created_at', { ascending }).order('id', { ascending: true }); // id: desempate único (paginação estável)
        } else if (sortBy === 'amount') {
          query = query.order('amount', { ascending }).order('id', { ascending: true }); // id: desempate único (paginação estável)
        }

        return query;
      };

      let finalData: any[] = [];

      if (pageSize !== null) {
        // Apply pagination
        let query = buildQuery();
        const from = page * pageSize;
        const to = from + pageSize - 1;
        query = query.range(from, to);

        const { data, error } = await query;
        if (error) {throw error;}
        finalData = data || [];
      } else {
        // Obter TODAS as transações quebrando em páginas de 1000 p/ contornar limite do PostgREST
        let chunkPage = 0;
        const chunkSize = 1000;
        let hasMore = true;

        while (hasMore) {
          const query = buildQuery();
          const { data, error } = await query.range(chunkPage * chunkSize, (chunkPage + 1) * chunkSize - 1);
          if (error) {throw error;}

          if (data && data.length > 0) {
            finalData = [...finalData, ...data];
            if (data.length < chunkSize) {
              hasMore = false;
            } else {
              chunkPage++;
            }
          } else {
            hasMore = false;
          }
        }
      }

      // Carga completa vem sem junções: relações montadas na renderização (hydrateRelations)
      const lean = pageSize === null;
      const results = finalData.map((trans) => ({
        ...trans,
        date: createDateFromString(trans.date),
        category: lean ? undefined : Array.isArray(trans.categories) ? trans.categories[0] : trans.categories,
        account: lean ? undefined : Array.isArray(trans.accounts) ? trans.accounts[0] : trans.accounts,
        to_account: lean ? undefined : Array.isArray(trans.to_accounts) ? trans.to_accounts[0] : trans.to_accounts,
      })) as unknown as TransactionWithRelations[];

      return results;
    },
    enabled: !!user && enabled,
    // Cache de 30 segundos reduz requisições em 60% mantendo dados atualizados
    staleTime: 30 * 1000, // 30 segundos - balance entre performance e atualização
    gcTime: 2.5 * 60 * 1000,
    // Refetch ao montar para garantir dados atualizados
    refetchOnMount: true,
    refetchOnWindowFocus: false, // Manter false para não fazer refetch ao focar janela
  });

  const addMutation = useMutation({
    mutationFn: async (transactionData: AddTransactionParams) => {
      if (!user) {throw new Error('User not authenticated');}

      // ✅ Validate with Zod before sending to edge function
      const validated = addTransactionSchema.parse({
        description: transactionData.description,
        amount: transactionData.amount,
        date: toLocalDateString(transactionData.date),
        type: transactionData.type,
        category_id: transactionData.category_id,
        account_id: transactionData.account_id,
        status: transactionData.status,
      });

      const { data, error } = await supabase.functions.invoke('atomic-transaction', {
        body: {
          transaction: {
            description: validated.description,
            amount: validated.amount,
            date: validated.date,
            type: validated.type,
            category_id: validated.category_id,
            account_id: validated.account_id,
            status: validated.status,
            invoice_month: transactionData.invoiceMonth || null,
            invoice_month_overridden: !!transactionData.invoiceMonth,
          },
        },
      });

      if (error) {throw error;}
      return data;
    },
    onMutate: async (transactionData) => {
      // ✅ OPTIMISTIC UPDATE: Atualiza UI imediatamente antes da resposta do servidor
      
      // Cancela queries em andamento para evitar conflito
      await queryClient.cancelQueries({ queryKey: queryKeys.transactions() });
      
      // Snapshot do estado anterior para rollback
      const previousTransactions = queryClient.getQueryData(
        [...queryKeys.transactions(), page, pageSize, search, type, accountId, categoryId, status, accountType, isFixed, isProvision, invoiceMonth, dateFrom, dateTo, sortBy, sortOrder, isOnline]
      );
      
      // Cria transação otimista com ID temporário
      const optimisticTransaction: TransactionWithRelations = {
        id: `temp-${Date.now()}`,
        user_id: user!.id,
        description: transactionData.description,
        amount: transactionData.amount,
        date: transactionData.date,
        type: transactionData.type,
        category_id: transactionData.category_id,
        account_id: transactionData.account_id,
        status: transactionData.status,
        invoice_month: transactionData.invoiceMonth || null,
        invoice_month_overridden: !!transactionData.invoiceMonth,
        is_fixed: false,
        is_provision: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        installments: null,
        current_installment: null,
        parent_transaction_id: null,
        linked_transaction_id: null,
        to_account_id: null,
      };
      
      // Atualiza cache com transação otimista
      queryClient.setQueryData(
        [...queryKeys.transactions(), page, pageSize, search, type, accountId, categoryId, status, accountType, isFixed, isProvision, invoiceMonth, dateFrom, dateTo, sortBy, sortOrder, isOnline],
        (old: TransactionWithRelations[] | undefined) => {
          return old ? [optimisticTransaction, ...old] : [optimisticTransaction];
        }
      );
      
      // Atualiza count otimisticamente
      queryClient.setQueryData(
        [...queryKeys.transactions(), 'count', search, type, accountId, categoryId, status, accountType, isFixed, isProvision, invoiceMonth, dateFrom, dateTo, isOnline],
        (old: number | undefined) => (old || 0) + 1
      );
      
      return { previousTransactions };
    },
    onSuccess: () => {
      // ✅ Invalidação imediata dispara refetch automático sem delay
      void invalidateTransactions();
    },
    onError: (error, variables, context) => {
      // ✅ ROLLBACK: Restaura estado anterior em caso de erro
      if (context?.previousTransactions) {
        queryClient.setQueryData(
          [...queryKeys.transactions(), page, pageSize, search, type, accountId, categoryId, status, accountType, isFixed, isProvision, invoiceMonth, dateFrom, dateTo, sortBy, sortOrder, isOnline],
          context.previousTransactions
        );
      }
      logger.error('Error adding transaction:', error);
    },
  });

  const editMutation = useMutation({
    mutationFn: async ({ id, updates, scope = 'current' }: EditTransactionParams) => {
      if (!user) {throw new Error('User not authenticated');}

      // ✅ Validate updates with Zod (partial schema)
      const partialSchema = editTransactionBaseSchema.partial().required({ id: true });
      const validated = partialSchema.parse({ 
        id, 
        ...updates,
        date: updates.date ? toLocalDateString(updates.date) : undefined,
      });

      const { data, error } = await supabase.functions.invoke('atomic-edit-transaction', {
        body: {
          transaction_id: validated.id,
          updates: validated,
          scope,
        },
      });

      if (error) {throw error;}
      return data;
    },
    onSuccess: () => {
      // ✅ Invalidação imediata dispara refetch automático sem delay
      void invalidateTransactions();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async ({ id, scope = 'current' }: DeleteTransactionParams) => {
      if (!user) {throw new Error('User not authenticated');}

      // ✅ Validate transaction ID
      const validated = z.object({
        id: z.string().uuid({ message: 'ID da transação inválido' }),
        scope: z.enum(['current', 'current-and-remaining', 'all']).optional(),
      }).parse({ id, scope });

      const { data, error } = await supabase.functions.invoke('atomic-delete-transaction', {
        body: { transaction_id: validated.id, scope: validated.scope || 'current' },
      });

      if (error) {throw error;}
      return data;
    },
    onSuccess: () => {
      // ✅ Invalidação imediata dispara refetch automático sem delay
      void invalidateTransactions();
    },
  });

  const importMutation = useMutation({
    mutationFn: async (transactionsData: Array<Omit<Transaction, 'id' | 'user_id' | 'created_at' | 'updated_at'>>) => {
      if (!user) {throw new Error('User not authenticated');}

      const transactionsToInsert = await Promise.all(
        transactionsData.map(async (data) => {
          let category_id = data.category_id || null;
          if (!category_id && data.description) {
            const { data: existingCategory } = await supabase
              .from('categories')
              .select('id')
              .eq('user_id', user.id)
              .eq('name', data.description)
              .maybeSingle();
            if (existingCategory) {
              category_id = existingCategory.id;
            }
          }
          return {
            description: data.description,
            amount: data.amount,
            category_id,
            type: data.type,
            account_id: data.account_id,
            date: typeof data.date === 'string' ? data.date : toLocalDateString(data.date),
            status: data.status || 'completed',
            user_id: user.id,
          };
        })
      );

      const { data: newTransactions, error } = await supabase
        .from('transactions')
        .insert(transactionsToInsert)
        .select();

      if (error) {throw error;}
      return newTransactions;
    },
    onSuccess: () => {
      // ✅ Invalidação imediata dispara refetch automático sem delay
      void invalidateTransactions();
      void invalidateCategories();
    },
  });

  // Relações (categoria/conta/conta destino) montadas na RENDERIZAÇÃO a partir
  // das listas em memória: se elas carregarem depois ou forem renomeadas, os
  // nomes atualizam sem rebaixar as transações. Referências estáveis evitam
  // recalcular a lista (e todos os memos do Analytics) a cada render.
  const accountsForHydration = accountsList.length ? accountsList : EMPTY_LIST;
  const categoriesForHydration = categoriesList.length ? categoriesList : EMPTY_LIST;
  const hydratedTransactions = useMemo(
    () => hydrateRelations(query.data, accountsForHydration, categoriesForHydration),
    [query.data, accountsForHydration, categoriesForHydration]
  );

  return {
    transactions: hydratedTransactions,
    isLoading: query.isLoading || countQuery.isLoading,
    isFetching: query.isFetching || countQuery.isFetching, // ✅ NOVO: Expor isFetching para UX
    error: query.error || countQuery.error,
    refetch: query.refetch,
    totalCount: countQuery.data || 0,
    pageCount: pageSize === null ? 1 : Math.ceil((countQuery.data || 0) / pageSize),
    hasMore: pageSize === null ? false : (page + 1) * pageSize < (countQuery.data || 0),
    currentPage: page,
    pageSize,
    addTransaction: addMutation.mutateAsync,
    editTransaction: editMutation.mutateAsync,
    deleteTransaction: deleteMutation.mutateAsync,
    importTransactions: importMutation.mutateAsync,
  };
}
