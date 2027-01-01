import { useFixedTransactions, notifyFixedTransactionsChange } from "@/hooks/useFixedTransactions";
import { useOnlineStatus } from "@/hooks/useOnlineStatus";
import { useQueryInvalidation } from "@/hooks/useQueryInvalidation";
import { offlineDatabase } from "@/lib/offlineDatabase";
import { useState, useEffect, useMemo, useRef } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TrendingUp, TrendingDown, Calendar, Search, CalendarPlus, DollarSign, MoreVertical } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { formatCurrency } from "@/lib/formatters";
import { logger } from "@/lib/logger";
import { AddFixedTransactionModal } from "./AddFixedTransactionModal";
import { EditFixedTransactionModal, type FixedSeriesEdit } from "./EditFixedTransactionModal";
import { Skeleton } from "@/components/ui/skeleton";
// FixedTransactionPageActions is available but unused currently
import { ImportFixedTransactionsModal } from "@/components/import/ImportFixedTransactionsModal";
import { useAuth } from "@/hooks/useAuth";
import { usePersistedFilters } from "@/hooks/usePersistedFilters";
import { FixedTransactionFilterDialog } from "@/components/fixedtransactions/FixedTransactionFilterDialog";
import { FixedTransactionFilterChips } from "@/components/fixedtransactions/FixedTransactionFilterChips";
import { FixedTransactionList } from "./FixedTransactionList";
import type { Category, Account, Transaction , TransactionRecord } from "@/types";
import { changedFields, filterAndSortFixed, fixedStats, toSeriesUpdates } from '@/lib/fixed/fixedView';
import { FIXED_REPORT_TITLE, fixedReportFileName, renderFixedReport } from '@/lib/fixed/fixedReport';
import { FIXED_EXPORT_PDF_EVENT } from '@/lib/fixed/exportEvent';
import { loadJsPDF } from '@/lib/lazyImports';
import {
  createErrorMessage,
  createFixedSeries,
  deleteFixedSeries,
  editFixedSeries,
  generateMoreMonths,
  type NewFixedInput,
} from '@/lib/fixed/fixedSeriesService';

interface FixedTransactionsFilters {
  searchTerm: string;
  filterType: "all" | "income" | "expense";
  categoryId: string;
  accountId: string;
  isProvision: string;
  sortBy: "data" | "valor";
}

export function FixedTransactionsPage({
  importModalOpen: externalImportModalOpen,
  onImportModalOpenChange,
  addModalOpen: externalAddModalOpen,
  onAddModalOpenChange,
}: {
  importModalOpen?: boolean;
  onImportModalOpenChange?: (open: boolean) => void;
  addModalOpen?: boolean;
  onAddModalOpenChange?: (open: boolean) => void;
} = {}) {
  const { invalidateTransactions } = useQueryInvalidation();
  // Usuário da sessão local: supabase.auth.getUser() consulta o servidor e, sem
  // internet, devolvia null — criar, editar e excluir não faziam nada
  const { user } = useAuth();
  
  // State for sort direction
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  
  // Filters with persistence
  const [filters, setFilters] = usePersistedFilters<FixedTransactionsFilters>(
    'fixed-transactions-filters',
    {
      searchTerm: "",
      filterType: "all",
      categoryId: "all",
      accountId: "all",
      isProvision: "all",
      sortBy: "data",
    }
  );

  const searchTerm = filters.searchTerm;
  const filterType = filters.filterType;
  const categoryId = filters.categoryId || "all";
  const accountId = filters.accountId || "all";
  const isProvision = filters.isProvision || "all";
  const sortBy = filters.sortBy || "data";

  const setSearchTerm = (value: string) => setFilters((prev) => ({ ...prev, searchTerm: value }));
  const setFilterType = (value: typeof filters.filterType) => setFilters((prev) => ({ ...prev, filterType: value }));
  const setCategoryId = (value: string) => setFilters((prev) => ({ ...prev, categoryId: value }));
  const setAccountId = (value: string) => setFilters((prev) => ({ ...prev, accountId: value }));
  const setIsProvision = (value: string) => setFilters((prev) => ({ ...prev, isProvision: value }));
  const setSortBy = (value: "data" | "valor") => setFilters((prev) => ({ ...prev, sortBy: value }));
  const toggleSortOrder = () => setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
  
  const isOnline = useOnlineStatus();

  // ✅ P0-7 FIX: Usar hook híbrido offline/online para transações fixas
  const { 
    data, 
    isLoading: loading, 
    refetch: loadFixedTransactions 
  } = useFixedTransactions();

  const transactions = data || [];

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [transactionToDelete, setTransactionToDelete] = useState<Transaction | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [internalAddModalOpen, setInternalAddModalOpen] = useState(false);
  const addModalOpen = externalAddModalOpen ?? internalAddModalOpen;
  const setAddModalOpen = (open: boolean) => {
    setInternalAddModalOpen(open);
    onAddModalOpenChange?.(open);
  };
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [transactionToEdit, setTransactionToEdit] = useState<Transaction | null>(null);
  const [internalImportModalOpen, setInternalImportModalOpen] = useState(false);
  const importModalOpen = externalImportModalOpen ?? internalImportModalOpen;
  const setImportModalOpen = (open: boolean) => {
    setInternalImportModalOpen(open);
    onImportModalOpenChange?.(open);
  };
  const [filterDialogOpen, setFilterDialogOpen] = useState(false);
  const { toast } = useToast();

  // Generate filter chips
  const filterChips = useMemo(() => {
    const chips = [];
    
    if (filterType !== "all") {
      const typeLabels = {
        income: "Receita",
        expense: "Despesa"
      };
      chips.push({
        id: "type",
        label: typeLabels[filterType],
        value: filterType,
        onRemove: () => setFilterType("all"),
      });
    }

    if (categoryId !== "all") {
      const category = categories.find((c) => c.id === categoryId);
      if (category) {
        chips.push({
          id: "category",
          label: category.name,
          value: categoryId,
          onRemove: () => setCategoryId("all"),
        });
      }
    }

    if (accountId !== "all") {
      const account = accounts.find((a) => a.id === accountId);
      if (account) {
        chips.push({
          id: "account",
          label: account.name,
          value: accountId,
          onRemove: () => setAccountId("all"),
        });
      }
    }

    if (isProvision !== "all") {
      chips.push({
        id: "provision",
        label: isProvision === "true" ? "Apenas valores previstos" : "Sem valores previstos",
        value: isProvision,
        onRemove: () => setIsProvision("all"),
      });
    }

    return chips;
  }, [filterType, categoryId, accountId, isProvision, categories, accounts]);

  const clearAllFilters = () => {
    setFilterType("all");
    setCategoryId("all");
    setAccountId("all");
    setIsProvision("all");
  };

  useEffect(() => {
    void loadAccounts();
    void loadCategories();
  }, [user?.id, isOnline]);

  const loadCategories = async () => {
    if (!user) {return;}
    try {
      if (!isOnline) {
        setCategories((await offlineDatabase.getCategories(user.id)) as Category[]);
        return;
      }

      const { data, error } = await supabase
        .from("categories")
        .select("*")
        .eq("user_id", user.id)
        .order("name", { ascending: true });

      if (error) {throw error;}
      setCategories(data || []);
    } catch (error) {
      logger.error("Error loading categories:", error);
    }
  };

  const loadAccounts = async () => {
    if (!user) {return;}
    try {
      if (!isOnline) {
        setAccounts(await offlineDatabase.getAccounts(user.id));
        return;
      }

      const { data, error } = await supabase
        .from("accounts")
        .select("id, name, type, balance, color, credit_limit, due_date, closing_date")
        .eq("user_id", user.id)
        .order("name", { ascending: true });

      if (error) {throw error;}
      setAccounts(data || []);
    } catch (error) {
      logger.error("Error loading accounts:", error);
    }
  };

  /** Depois de qualquer gravação: lista local, outras telas e (online) as consultas do app. */
  const refreshAfterWrite = async (online: boolean): Promise<void> => {
    if (online) {await invalidateTransactions();}
    void loadFixedTransactions();
    notifyFixedTransactionsChange();
  };

  const handleAdd = async (transaction: NewFixedInput & { is_fixed: boolean }) => {
    if (!user) {return;}
    try {
      const outcome = await createFixedSeries(user.id, transaction, isOnline);
      if (outcome.mode === 'offline') {
        toast({ title: "Lançamento salvo offline", description: "Será sincronizado quando houver conexão." });
      } else {
        toast({
          title: "Lançamento fixo adicionado",
          description: `${outcome.createdCount - 1} lançamento(s) gerado(s), até dezembro`,
        });
      }
      if (outcome.mode === 'online' && outcome.dayNotAdjusted) {
        toast({
          title: "Confira o dia do vencimento",
          description: "O lançamento foi criado, mas o dia não pôde ser ajustado. Edite-o no Planejamento.",
          variant: "destructive",
        });
      }
      await refreshAfterWrite(outcome.mode === 'online');
      setAddModalOpen(false);
    } catch (error) {
      logger.error("Error adding fixed transaction:", error);
      toast({ title: "Erro ao adicionar lançamento", description: createErrorMessage(error), variant: "destructive" });
    }
  };

  const handleEditClick = async (transaction: Transaction) => {
    setTransactionToEdit(transaction);
    setEditModalOpen(true);
  };

  const handleEdit = async (transaction: FixedSeriesEdit) => {
    if (!user || !transactionToEdit) {return;}

    const updates = changedFields(transactionToEdit, transaction);
    const dayUpdate = transaction.day_of_month ? { day_of_month: transaction.day_of_month } : {};
    if (Object.keys(updates).length === 0 && !transaction.day_of_month) {
      toast({ title: "Nenhuma alteração", description: "Nenhum campo foi modificado." });
      setEditModalOpen(false);
      return;
    }

    // Atualização otimista: fecha o modal e mostra a alteração na hora
    setEditModalOpen(false);
    const original = transactionToEdit;
    setTransactionToEdit(null);
    await offlineDatabase.saveTransactions([{ ...original, ...updates } as unknown as TransactionRecord]);
    void loadFixedTransactions();
    notifyFixedTransactionsChange();
    toast({ title: "Salvando...", description: "Atualizando lançamento em segundo plano." });

    try {
      const outcome = await editFixedSeries(user.id, transaction.id, { ...toSeriesUpdates(updates), ...dayUpdate }, isOnline);
      if (outcome.mode === 'online') {
        toast({
          title: "Lançamentos atualizados",
          description: "O lançamento fixo e todas as ocorrências pendentes foram atualizados. As concluídas foram preservadas.",
        });
        await refreshAfterWrite(true);
      } else {
        toast({ title: "Alteração salva offline", description: "Será sincronizada quando houver conexão." });
      }
    } catch (error) {
      // Nada foi gravado (a edição é atômica): desfaz a alteração otimista local
      await offlineDatabase.saveTransactions([original as unknown as TransactionRecord]);
      void loadFixedTransactions();
      notifyFixedTransactionsChange();
      logger.error("Error updating transaction:", error);
      const message = error instanceof Error ? error.message : (error as { message?: string })?.message ?? String(error);
      toast({ title: "Erro ao atualizar", description: `Nenhuma ocorrência foi alterada. ${message}`.trim(), variant: "destructive" });
    }
  };

  const handleDeleteClick = async (transaction: Transaction) => {
    setTransactionToDelete(transaction);
    setDeleteDialogOpen(true);
  };

  const handleConfirmDelete = async () => {
    if (!transactionToDelete) {return;}
    if (!user) {return;}
    try {
      const outcome = await deleteFixedSeries(user.id, transactionToDelete.id, isOnline);
      if (outcome.mode === 'offline') {
        toast({ title: "Removido offline", description: "Sincronizará quando online." });
      } else {
        toast({
          title: "Lançamento removido",
          description: outcome.keptCompleted
            ? "O lançamento fixo foi removido. As ocorrências já concluídas foram preservadas."
            : "O lançamento e suas ocorrências pendentes foram removidos.",
        });
      }
      await refreshAfterWrite(outcome.mode === 'online');
    } catch (error) {
      logger.error("Error deleting transaction:", error);
      const message = error instanceof Error ? error.message : String(error);
      toast({ title: "Erro ao remover", description: `Não foi possível remover o lançamento: ${message}`, variant: "destructive" });
    } finally {
      setTransactionToDelete(null);
      setDeleteDialogOpen(false);
    }
  };

  const handleGenerateNext12Months = async (transactionId: string) => {
    try {
      if (!user) {return;}
      const outcome = await generateMoreMonths(user.id, transactionId);
      if (outcome.status === 'not_synced') {
        toast({
          title: "Aguarde a sincronização",
          description: "Este lançamento ainda não foi sincronizado com o servidor. Tente novamente em instantes.",
          variant: "destructive",
        });
        return;
      }
      toast({ title: "Lançamentos gerados", description: `12 novos meses foram gerados com sucesso.` });
      await refreshAfterWrite(true);
    } catch (error) {
      logger.error("Error generating next 12 months:", error);
      toast({ title: "Erro ao gerar lançamentos", description: "Não foi possível gerar os próximos 12 meses.", variant: "destructive" });
    }
  };

  const filteredTransactions = useMemo(
    () => filterAndSortFixed(transactions, { searchTerm, filterType, categoryId, accountId, isProvision, sortBy }, sortOrder),
    [transactions, searchTerm, filterType, categoryId, accountId, isProvision, sortBy, sortOrder]
  );

  const stats = useMemo(() => fixedStats(filteredTransactions), [filteredTransactions]);

  // Relatório com o que está na tela: mesmos filtros, busca e ordem
  const exportingRef = useRef(false);
  const handleExportPDF = async () => {
    if (exportingRef.current) {return;} // clique duplo não gera dois arquivos
    if (filteredTransactions.length === 0) {
      toast({ title: "Nada para exportar", description: "Nenhum lançamento fixo com os filtros atuais." });
      return;
    }
    exportingRef.current = true;
    try {
      const { jsPDF } = await loadJsPDF();
      const generatedAt = new Date();
      const pdf = new jsPDF("p", "mm", "a4");
      pdf.setProperties({ title: FIXED_REPORT_TITLE, creator: "PlaniFlow" });
      renderFixedReport(pdf, {
        items: filteredTransactions,
        categories,
        accounts,
        filters: [...filterChips.map((c) => c.label), ...(searchTerm.trim() ? [`Busca: "${searchTerm.trim()}"`] : [])],
        generatedAt,
      });
      pdf.save(fixedReportFileName(generatedAt));
      toast({ title: "Relatório exportado", description: "O download do PDF foi iniciado." });
    } catch (error) {
      logger.error("Erro ao gerar PDF do Planejamento:", error);
      toast({ title: "Erro na exportação", description: "Não foi possível gerar o PDF. Tente novamente.", variant: "destructive" });
    } finally {
      exportingRef.current = false;
    }
  };

  // O botão "Exportar PDF" do cabeçalho pede a exportação por evento
  const exportPdfRef = useRef(handleExportPDF);
  exportPdfRef.current = handleExportPDF;
  useEffect(() => {
    const onExport = (): void => { void exportPdfRef.current(); };
    window.addEventListener(FIXED_EXPORT_PDF_EVENT, onExport);
    return () => window.removeEventListener(FIXED_EXPORT_PDF_EVENT, onExport);
  }, []);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid gap-4 md:grid-cols-3">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-32" />
          ))}
        </div>
        <Skeleton className="h-64" />
      </div>
    );
  }

  return (
    <div className="spacing-responsive-md fade-in pb-6 sm:pb-8">

      {/* Stats Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-4">
        <Card className="financial-card">
          <CardContent className="p-3">
            <div className="flex flex-col items-center text-center gap-3">
              <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
                <Calendar className="h-5 w-5 text-primary" />
              </div>
              <div>
                <p className="text-caption text-muted-foreground">
                  Total de Fixas
                </p>
                <div className="balance-text">{stats.totalFixed}</div>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="financial-card">
          <CardContent className="p-3">
            <div className="flex flex-col items-center text-center gap-3">
              <div className="w-10 h-10 rounded-full bg-success/10 flex items-center justify-center">
                <TrendingUp className="h-5 w-5 text-success" />
              </div>
              <div>
                <p className="text-caption text-muted-foreground">
                  Receitas Mensais
                </p>
                <div className="balance-text balance-positive">
                  {formatCurrency(stats.monthlyIncome * 100)}
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="financial-card">
          <CardContent className="p-3">
            <div className="flex flex-col items-center text-center gap-3">
              <div className="w-10 h-10 rounded-full bg-destructive/10 flex items-center justify-center">
                <TrendingDown className="h-5 w-5 text-destructive" />
              </div>
              <div>
                <p className="text-caption text-muted-foreground">
                  Despesas Mensais
                </p>
                <div className="balance-text balance-negative">
                  {formatCurrency(stats.monthlyExpenses * 100)}
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="financial-card">
          <CardContent className="p-3">
            <div className="flex flex-col items-center text-center gap-3">
              <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
                <DollarSign className="h-5 w-5 text-primary" />
              </div>
              <div>
                <p className="text-caption text-muted-foreground">
                  Saldo Mensal
                </p>
                <div
                  className={`balance-text ${
                    stats.monthlyBalance >= 0
                      ? "balance-positive"
                      : "balance-negative"
                  }`}
                >
                  {formatCurrency(stats.monthlyBalance * 100)}
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Filters Card */}
      <Card className="mb-4">
        <CardContent className="p-4 space-y-4">
          <div className="flex flex-col gap-4">
            {/* Filter button and active chips */}
            <div className="flex flex-wrap items-center gap-3">
              <FixedTransactionFilterDialog
                open={filterDialogOpen}
                onOpenChange={setFilterDialogOpen}
                filterType={filterType}
                onFilterTypeChange={(value) => setFilterType(value as typeof filterType)}
                categoryId={categoryId}
                onCategoryIdChange={setCategoryId}
                accountId={accountId}
                onAccountIdChange={setAccountId}
                isProvision={isProvision}
                onIsProvisionChange={setIsProvision}
                activeFiltersCount={filterChips.length}
                accounts={accounts}
                categories={categories}
              />
              
              <FixedTransactionFilterChips
                chips={filterChips}
                onClearAll={clearAllFilters}
              />
            </div>

            {/* Search with Sort Dropdown */}
            <div className="flex items-center gap-3">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Buscar planejamento..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-10"
                />
              </div>

              {/* Sort Dropdown and Order Button */}
              <div className="flex items-center gap-2">
                <Select value={sortBy} onValueChange={(value) => setSortBy(value as "data" | "valor")}>
                  <SelectTrigger className="w-32">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="data">Data</SelectItem>
                    <SelectItem value="valor">Valor</SelectItem>
                  </SelectContent>
                </Select>

                <Button
                  variant="outline"
                  size="icon"
                  onClick={toggleSortOrder}
                >
                  {sortOrder === 'asc' ? '↑' : '↓'}
                </Button>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Nota informativa sobre o botão de renovação */}
      <Card className="mb-4">
        <CardContent className="p-4">
          <div className="flex gap-3 items-start">
            <CalendarPlus className="h-5 w-5 text-primary mt-0.5 flex-shrink-0" />
            <p className="text-body text-muted-foreground">
              <strong>Dica:</strong> Use o botão <MoreVertical className="h-4 w-4 inline mx-1" /> ao lado de cada lançamento 
              para gerar os próximos 12 meses dele, ou o botão &quot;Gerar 12 meses&quot; no topo para gerar os de todos.
            </p>
          </div>
        </CardContent>
      </Card>

      <div className="space-y-4">
        <FixedTransactionList
          transactions={filteredTransactions}
          accounts={accounts}
          categories={categories}
          onEdit={handleEditClick}
          onDelete={handleDeleteClick}
          onGenerateNext12Months={handleGenerateNext12Months}
        />
      </div>

      {/* AlertDialog para confirmação de exclusão */}
      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Excluir Lançamento Fixo?</AlertDialogTitle>
            <AlertDialogDescription>
              {transactionToDelete && (
                <>
                  Você está prestes a excluir o lançamento fixo &quot;{transactionToDelete.description}&quot;.
                  <br /><br />
                  <strong>Atenção:</strong> Esta ação removerá o lançamento principal e todos os lançamentos 
                  <strong> pendentes</strong> associados. Os lançamentos já concluídos não serão afetados. 
                  Esta ação não pode ser desfeita.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleConfirmDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              Excluir
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AddFixedTransactionModal
        open={addModalOpen}
        onOpenChange={setAddModalOpen}
        onAddTransaction={handleAdd}
        accounts={accounts as any}
      />

      {transactionToEdit && (
        <EditFixedTransactionModal
          open={editModalOpen}
          onOpenChange={(open) => {
            setEditModalOpen(open);
            if (!open) {setTransactionToEdit(null);}
          }}
          onEditTransaction={handleEdit}
          transaction={transactionToEdit}
          accounts={accounts as any}
          hideStatusAndInvoice={true}
        />
      )}

      <ImportFixedTransactionsModal
        open={importModalOpen}
        onOpenChange={setImportModalOpen}
        onImportComplete={loadFixedTransactions}
        accounts={accounts as any}
        categories={categories}
      />
    </div>
  );
}
