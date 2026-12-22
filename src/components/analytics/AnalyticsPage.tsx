import { logger } from "@/lib/logger";

import { useMemo, useState, useRef, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  BarChart3,
  TrendingUp,
  TrendingDown,
  Search,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { useChartResponsive } from "@/hooks/useChartResponsive";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import {
  formatCurrencyForAxis,
  getBarChartAxisProps,
} from "@/lib/chartUtils";
import {
  Bar,
  ResponsiveContainer,
  XAxis,
  YAxis,
  Line,
  ComposedChart,
  ReferenceLine,
} from "recharts";
import { loadHtmlToImage, loadJsPDF } from "@/lib/lazyImports";
import { format, addMonths, subMonths } from "date-fns";
import { ANALYTICS_EXPORT_PDF_EVENT } from "@/lib/analytics/exportEvent";
import { ptBR } from "date-fns/locale";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { useCategories } from "@/hooks/useCategories";
import { formatCurrency } from "@/lib/formatters";
import { TransactionFilterChips } from "@/components/transactions/TransactionFilterChips";
import { AnalyticsFilterDialog } from "@/components/analytics/AnalyticsFilterDialog";
import { usePersistedFilters } from "@/hooks/usePersistedFilters";
import { AccountBarChartCard } from "@/components/analytics/AccountBarChartCard";
import { CategoryPieChartCard } from "@/components/analytics/CategoryPieChartCard";
import { CategoryReportCard } from "@/components/analytics/CategoryReportCard";
import {
  CHART_COLORS,
  accountBalanceBars,
  balanceBarsOfType,
  categoryReport,
  creditAvailableBars,
  filterTransactions,
  hasNonZero,
  isTransferLike,
  monthlyReport,
  overdraftAvailableBars,
  totalsByType as computeTotalsByType,
  usedLimitBars,
  type AccountBar,
  type AnalyticsFilterValues,
} from "@/lib/analytics/analyticsData";

interface Account {
  id: string;
  name: string;
  type: "checking" | "savings" | "credit" | "investment" | "meal_voucher";
  balance: number;
  color: string;
  limit_amount?: number | null;
  due_date?: number | null;
  closing_date?: number | null;
  ignored?: boolean;
}

interface Transaction {
  id: string;
  description: string;
  amount: number;
  date: Date | string;
  type: "income" | "expense" | "transfer";
  category: string;
  category_id?: string | null;
  accountId?: string;
  account_id?: string;
  status: "pending" | "completed";
  to_account_id?: string | null;
  linked_transaction_id?: string | null;
  is_provision?: boolean | null;
}


interface AnalyticsPageProps {
  transactions: Transaction[];
  accounts: Account[];
  initialDateFilter?: "all" | "current_month" | "month_picker" | "custom";
  initialSelectedMonth?: Date;
  initialCustomStartDate?: Date;
  initialCustomEndDate?: Date;
}

interface AnalyticsFilters {
  searchTerm: string;
  filterType: "all" | "income" | "expense" | "transfer";
  filterAccount: string;
  filterCategory: string;
  filterStatus: "all" | "pending" | "completed";
  dateFilter: "all" | "current_month" | "month_picker" | "custom";
  selectedMonth: string;
  customStartDate?: string;
  customEndDate?: string;
  categoryChartType: "expense" | "income";
}

interface DotProps {
  cx?: number;
  cy?: number;
  payload?: {
    saldo?: number;
    month?: string;
  };
  index: number;
}

const COLORS = CHART_COLORS;

// Captura dos cartões para o PDF. Antes: PNG com pixelRatio 3. O jsPDF descompacta
// cada PNG (≈22 MB por cartão) e, com ~13 cartões, estourava a memória
// ("Array buffer allocation failed") e o PDF não era gerado. JPEG entra no PDF
// sem descompactar; 2x numa folha A4 dá ~390 dpi.
const PDF_CAPTURE_PIXEL_RATIO = 2;
const PDF_CAPTURE_JPEG_QUALITY = 0.92;

interface AccountChartSpec {
  key: string;
  title: string;
  data: AccountBar[];
  variant: 'balance' | 'used';
  tooltipLabel: string;
}

export default function AnalyticsPage({
  transactions,
  accounts,
  initialDateFilter = "current_month",
  initialSelectedMonth = new Date(),
  initialCustomStartDate = undefined,
  initialCustomEndDate = undefined,
}: AnalyticsPageProps) {
  // Filters with persistence
  const [filters, setFilters] = usePersistedFilters<AnalyticsFilters>(
          'analytics-filters',
    {
      searchTerm: "",
      filterType: "all",
      filterAccount: "all",
      filterCategory: "all",
      filterStatus: "all",
      dateFilter: initialDateFilter,
      selectedMonth: initialSelectedMonth.toISOString(),
      customStartDate: initialCustomStartDate?.toISOString(),
      customEndDate: initialCustomEndDate?.toISOString(),
      categoryChartType: "expense",
    }
  );

  // Extract values for easier access
  const searchTerm = filters.searchTerm;
  const filterType = filters.filterType;
  const filterAccount = filters.filterAccount;
  const filterCategory = filters.filterCategory;
  const filterStatus = filters.filterStatus;
  const dateFilter = filters.dateFilter;
  const selectedMonth = new Date(filters.selectedMonth);
  const customStartDate = filters.customStartDate ? new Date(filters.customStartDate) : undefined;
  const customEndDate = filters.customEndDate ? new Date(filters.customEndDate) : undefined;


  // Setters
  const setSearchTerm = (value: string) => setFilters((prev) => ({ ...prev, searchTerm: value }));
  const setFilterType = (value: typeof filters.filterType) => setFilters((prev) => ({ ...prev, filterType: value }));
  const setFilterAccount = (value: string) => setFilters((prev) => ({ ...prev, filterAccount: value }));
  const setFilterCategory = (value: string) => setFilters((prev) => ({ ...prev, filterCategory: value }));
  const setFilterStatus = (value: typeof filters.filterStatus) => setFilters((prev) => ({ ...prev, filterStatus: value }));
  const setDateFilter = (value: typeof filters.dateFilter) => setFilters((prev) => ({ ...prev, dateFilter: value }));
  const setSelectedMonth = (value: Date) => setFilters((prev) => ({ ...prev, selectedMonth: value.toISOString() }));
  const setCustomStartDate = (value: Date | undefined) => setFilters((prev) => ({ ...prev, customStartDate: value?.toISOString() }));
  const setCustomEndDate = (value: Date | undefined) => setFilters((prev) => ({ ...prev, customEndDate: value?.toISOString() }));


  const [filterDialogOpen, setFilterDialogOpen] = useState(false);
  
  // States for chart highlighting
  const [activeMonthlyKey, setActiveMonthlyKey] = useState<string | null>(null);

  const { toast } = useToast();
  const {
    chartConfig: responsiveConfig,
    isMobile,
    isDesktop,
  } = useChartResponsive();
  
  const chartHeight = isDesktop 
    ? "aspect-auto h-[576px]" 
    : isMobile ? "min-h-[350px]" : responsiveConfig.containerHeight;
  const { categories } = useCategories();
  
  const contentRef = useRef<HTMLDivElement>(null);


  const filterValues: AnalyticsFilterValues = {
    searchTerm, filterType, filterAccount, filterCategory, filterStatus,
    dateFilter, selectedMonth, customStartDate, customEndDate,
  };
  // filterValues deriva de `filters` (objeto persistido): basta ele na dependência
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const filteredTransactions = useMemo(() => filterTransactions(transactions, filterValues, categories), [transactions, filters, categories]);

  // Lista base para gráficos/relatórios: sempre sem transferências
  const nonTransferFilteredTransactions = useMemo(
    () => filteredTransactions.filter((t) => !isTransferLike(t)),
    [filteredTransactions]
  );
  const expenseData = useMemo(() => categoryReport(nonTransferFilteredTransactions, 'expense', categories), [nonTransferFilteredTransactions, categories]);
  const incomeData = useMemo(() => categoryReport(nonTransferFilteredTransactions, 'income', categories), [nonTransferFilteredTransactions, categories]);
  // O saldo acumulado usa TODAS as transações: não respeita os filtros (pedido do usuário)
  const monthlyData = useMemo(() => monthlyReport(nonTransferFilteredTransactions, transactions, accounts), [nonTransferFilteredTransactions, transactions, accounts]);
  const totalsByType = useMemo(() => computeTotalsByType(nonTransferFilteredTransactions), [nonTransferFilteredTransactions]);

  // Gráficos de barras por conta, na ordem da tela (valores em reais)
  const accountCharts = useMemo((): AccountChartSpec[] => [
    { key: 'accounts', title: 'Saldos por Conta', data: accountBalanceBars(accounts), variant: 'balance', tooltipLabel: ' - Saldo' },
    { key: 'investment', title: 'Saldo de Conta Investimento', data: balanceBarsOfType(accounts, 'investment'), variant: 'balance', tooltipLabel: ' - Saldo' },
    { key: 'savings', title: 'Saldo de Conta Poupança', data: balanceBarsOfType(accounts, 'savings'), variant: 'balance', tooltipLabel: ' - Saldo' },
    { key: 'checking', title: 'Saldo de Conta Corrente', data: balanceBarsOfType(accounts, 'checking'), variant: 'balance', tooltipLabel: ' - Saldo' },
    { key: 'meal', title: 'Saldo de Vale Refeição/Alimentação', data: balanceBarsOfType(accounts, 'meal_voucher'), variant: 'balance', tooltipLabel: ' - Saldo' },
    { key: 'credit-available', title: 'Crédito Disponível - Cartões', data: creditAvailableBars(accounts), variant: 'balance', tooltipLabel: ' - Crédito Disponível' },
    { key: 'credit-used', title: 'Limite Usado - Cartões', data: usedLimitBars(accounts, 'credit'), variant: 'used', tooltipLabel: ' - Limite Usado' },
    { key: 'overdraft-available', title: 'Crédito Disponível - Cheque Especial', data: overdraftAvailableBars(accounts), variant: 'balance', tooltipLabel: 'Disponível' },
    { key: 'overdraft-used', title: 'Limite Usado - Cheque Especial', data: usedLimitBars(accounts, 'checking'), variant: 'used', tooltipLabel: ' - Limite Usado' },
  ], [accounts]);

  const handleExportPDF = async () => {
    if (!contentRef.current) {
      toast({
        title: "Erro",
        description: "Conteúdo não encontrado para exportação.",
        variant: "destructive",
      });
      return;
    }

    toast({
      title: "Gerando Relatório...",
      description: "Preparando documento gerencial em alta qualidade.",
    });

    try {
      // Preparação visual para captura
      window.scrollTo(0, 0);
      await new Promise((resolve) => setTimeout(resolve, 1000));

      // Carregar bibliotecas
      const { jsPDF } = await loadJsPDF();
      const htmlToImage = await loadHtmlToImage();

      // Configuração do PDF (A4)
      const pdf = new jsPDF("p", "mm", "a4");
      const pageWidth = pdf.internal.pageSize.getWidth();
      const pageHeight = pdf.internal.pageSize.getHeight();
      const margin = 20;
      const contentWidth = pageWidth - 2 * margin;
      
      // Cores e Estilos
      const primaryColor = [15, 23, 42]; // Slate 900
      const accentColor = [100, 116, 139]; // Slate 500
      const lineColor = [226, 232, 240]; // Slate 200

      // Função de Cabeçalho
      const addHeader = () => {
        // Fundo do cabeçalho
        pdf.setFillColor(248, 250, 252);
        pdf.rect(0, 0, pageWidth, 35, 'F');
        
        // Título Principal
        pdf.setFontSize(22);
        pdf.setTextColor(primaryColor[0], primaryColor[1], primaryColor[2]);
        pdf.setFont("helvetica", "bold");
        pdf.text("Relatório Financeiro", margin, 22);
        
        // Data e Metadados
        pdf.setFontSize(9);
        pdf.setTextColor(accentColor[0], accentColor[1], accentColor[2]);
        pdf.setFont("helvetica", "normal");
        
        const today = format(new Date(), "dd 'de' MMMM 'de' yyyy", { locale: ptBR });
        const time = format(new Date(), "HH:mm", { locale: ptBR });
        
        pdf.text(`${today} às ${time}`, pageWidth - margin, 18, { align: "right" });
        pdf.text("Documento Gerencial", pageWidth - margin, 24, { align: "right" });
        
        // Linha separadora
        pdf.setDrawColor(lineColor[0], lineColor[1], lineColor[2]);
        pdf.setLineWidth(0.5);
        pdf.line(margin, 35, pageWidth - margin, 35);
      };

      // Função de Rodapé
      const addFooter = (pageCurrent: number) => {
        pdf.setDrawColor(lineColor[0], lineColor[1], lineColor[2]);
        pdf.line(margin, pageHeight - 15, pageWidth - margin, pageHeight - 15);
        
        pdf.setFontSize(8);
        pdf.setTextColor(accentColor[0], accentColor[1], accentColor[2]);
        pdf.text("Confidencial - Uso Interno", margin, pageHeight - 10);
        pdf.text(`Página ${pageCurrent}`, pageWidth - margin, pageHeight - 10, { align: "right" });
      };

      let currentY = 45; // Começar abaixo do cabeçalho
      let pageNumber = 1;

      // Iniciar primeira página
      addHeader();

      // 1. Seção de Resumo (Cards do Topo)
      const summarySection = contentRef.current.querySelector(".analytics-section");
      if (summarySection && summarySection instanceof HTMLElement) {
        // Título da Seção
        pdf.setFontSize(14);
        pdf.setTextColor(primaryColor[0], primaryColor[1], primaryColor[2]);
        pdf.setFont("helvetica", "bold");
        pdf.text("Resumo Executivo", margin, currentY);
        currentY += 8;

        // Captura dos cards de resumo
        const dataUrl = await htmlToImage.toJpeg(summarySection, {
          pixelRatio: PDF_CAPTURE_PIXEL_RATIO,
          quality: PDF_CAPTURE_JPEG_QUALITY,
          backgroundColor: "#ffffff",
          style: { color: '#0f172a' }
        });

        const imgProps = pdf.getImageProperties(dataUrl);
        const imgHeight = (imgProps.height * contentWidth) / imgProps.width;

        pdf.addImage(dataUrl, "JPEG", margin, currentY, contentWidth, imgHeight);
        currentY += imgHeight + 15;
      }

      // 2. Gráficos e Tabelas Detalhadas
      const cards = Array.from(contentRef.current.querySelectorAll(".financial-card"));
      const contentCards = cards.slice(3); // Pular os 3 primeiros cards de resumo

      if (contentCards.length > 0) {
          // Título da Seção de Gráficos
          if (currentY + 20 > pageHeight - 20) {
             addFooter(pageNumber);
             pdf.addPage();
             pageNumber++;
             addHeader();
             currentY = 45;
          }
          
          pdf.setFontSize(14);
          pdf.setTextColor(primaryColor[0], primaryColor[1], primaryColor[2]);
          pdf.setFont("helvetica", "bold");
          pdf.text("Análise Detalhada", margin, currentY);
          currentY += 10;
      }

      let i = 0;
      while (i < contentCards.length) {
        const card = contentCards[i] as HTMLElement;
        if (!card) { i++; continue; }

        // Captura do card atual
        const dataUrl1 = await htmlToImage.toJpeg(card, {
             pixelRatio: PDF_CAPTURE_PIXEL_RATIO,
          quality: PDF_CAPTURE_JPEG_QUALITY,
             backgroundColor: "#ffffff",
             style: { color: '#0f172a' }
        });
        const imgProps1 = pdf.getImageProperties(dataUrl1);
        
        // Verificar se podemos colocar lado a lado com o próximo
        let placedSideBySide = false;
        
        if (i + 1 < contentCards.length) {
            const nextCard = contentCards[i+1] as HTMLElement;
            
            // Heurística: Agrupar se ambos não forem tabelas e não forem o gráfico de evolução mensal (que é largo)
            const isTable1 = card.querySelector('table') !== null;
            const isTable2 = nextCard.querySelector('table') !== null;
            const title1 = card.querySelector("h3")?.textContent || "";
            const title2 = nextCard.querySelector("h3")?.textContent || "";
            const isWide1 = title1.includes("Evolução Mensal");
            const isWide2 = title2.includes("Evolução Mensal");

            if (!isTable1 && !isTable2 && !isWide1 && !isWide2) {
                 const dataUrl2 = await htmlToImage.toJpeg(nextCard, {
                    pixelRatio: PDF_CAPTURE_PIXEL_RATIO,
          quality: PDF_CAPTURE_JPEG_QUALITY,
                    backgroundColor: "#ffffff",
                    style: { color: '#0f172a' }
                 });
                 const imgProps2 = pdf.getImageProperties(dataUrl2);

                 // Layout de 2 colunas
                 const gap = 10;
                 const colWidth = (contentWidth - gap) / 2;
                 
                 // Calcular alturas proporcionais
                 const h1 = (colWidth / imgProps1.width) * imgProps1.height;
                 const h2 = (colWidth / imgProps2.width) * imgProps2.height;
                 const maxHeight = Math.max(h1, h2);

                 // Verificar quebra de página
                 if (currentY + maxHeight + 10 > pageHeight - 20) {
                    addFooter(pageNumber);
                    pdf.addPage();
                    pageNumber++;
                    addHeader();
                    currentY = 45;
                 }

                 pdf.addImage(dataUrl1, "JPEG", margin, currentY, colWidth, h1);
                 pdf.addImage(dataUrl2, "JPEG", margin + colWidth + gap, currentY, colWidth, h2);

                 currentY += maxHeight + 15;
                 i += 2;
                 placedSideBySide = true;
            }
        }

        if (!placedSideBySide) {
            // Renderizar largura total
            const imgHeight = (imgProps1.height * contentWidth) / imgProps1.width;
            
            if (currentY + imgHeight + 10 > pageHeight - 20) {
                addFooter(pageNumber);
                pdf.addPage();
                pageNumber++;
                addHeader();
                currentY = 45;
            }

            pdf.addImage(dataUrl1, "JPEG", margin, currentY, contentWidth, imgHeight);
            currentY += imgHeight + 15;
            i++;
        }
      }

      // Finalizar última página
      addFooter(pageNumber);

      // Nome do arquivo
      const periodLabel =
        dateFilter === "current_month"
          ? format(new Date(), "MMMM-yyyy", { locale: ptBR })
          : dateFilter === "month_picker"
          ? format(selectedMonth, "MMMM-yyyy", { locale: ptBR })
          : "personalizado";
      
      pdf.save(`Relatorio_Gerencial_${periodLabel}.pdf`);

      toast({
        title: "Relatório Exportado",
        description: "O download do seu relatório gerencial foi iniciado.",
      });

    } catch (error) {
      logger.error("Erro ao gerar PDF:", error);
      toast({
        title: "Erro na Exportação",
        description: "Não foi possível gerar o documento PDF. Tente novamente.",
        variant: "destructive",
      });
    }
  };

  // O botão "Exportar PDF" do cabeçalho pede a exportação por evento
  const exportPdfRef = useRef(handleExportPDF);
  exportPdfRef.current = handleExportPDF;
  useEffect(() => {
    const onExport = (): void => { void exportPdfRef.current(); };
    window.addEventListener(ANALYTICS_EXPORT_PDF_EVENT, onExport);
    return () => window.removeEventListener(ANALYTICS_EXPORT_PDF_EVENT, onExport);
  }, []);

  const chartConfig = {
    receitas: {
      label: "Receitas",
      color: "hsl(var(--success))",
    },
    despesas: {
      label: "Despesas",
      color: "hsl(var(--destructive))",
    },
    saldo: {
      label: "Saldo Acumulado",
      color: "hsl(var(--primary))",
    },
  };

  // Chart config específico para o gráfico de categorias
  // Memoize tooltip formatters to prevent re-renders
  const monthlyTooltipFormatter = useMemo(
    () => (value: number, name: string) => [
      formatCurrency(value * 100),
      name === "receitas"
        ? " - Receitas"
        : name === "despesas"
        ? " - Despesas"
        : name === "saldo"
        ? " - Saldo Acumulado"
        : ` - ${name}`,
    ],
    [formatCurrency]
  );

  // Memoize custom dot renderer with unique keys for Line chart
  const renderMonthlyDot = useMemo(
    () => (props: DotProps) => {
      const { cx, cy, payload, index } = props;
      const saldo = payload?.saldo || 0;
      const uniqueKey = `monthly-dot-${index}-${payload?.month || index}`;
      return (
        <circle
          key={uniqueKey}
          cx={cx}
          cy={cy}
          r={isMobile ? 3 : 4}
          fill={
            saldo >= 0
              ? "hsl(var(--primary))"
              : "hsl(var(--destructive))"
          }
          stroke="hsl(var(--background))"
          strokeWidth={2}
        />
      );
    },
    [isMobile]
  );

  const categoryChartConfig = useMemo(() => {
    const config: Record<string, { label: string; color: string }> = {};
    
    // Process income data
    incomeData.forEach((item, index) => {
      config[item.category] = {
        label: item.category,
        color: item.fill || COLORS[index % COLORS.length],
      };
    });

    // Process expense data
    expenseData.forEach((item, index) => {
      config[item.category] = {
        label: item.category,
        color: item.fill || COLORS[index % COLORS.length],
      };
    });

    return config;
  }, [incomeData, expenseData]);

  // Filter chips configuration
  const filterChips = useMemo(() => {
    const chips: Array<{
      id: string;
      label: string;
      value: string;
      color?: string;
      onRemove: () => void;
    }> = [];

    if (searchTerm) {
      chips.push({
        id: "search",
        label: `Busca: ${searchTerm}`,
        value: searchTerm,
        onRemove: () => setSearchTerm(""),
      });
    }

    if (filterType !== "all") {
      const typeLabels = {
        income: "Receitas",
        expense: "Despesas",
        transfer: "Transferências",
      };
      chips.push({
        id: "type",
        label: `Tipo: ${typeLabels[filterType as keyof typeof typeLabels]}`,
        value: filterType,
        onRemove: () => setFilterType("all"),
      });
    }

    if (filterAccount !== "all") {
      const account = accounts.find((a) => a.id === filterAccount);
      chips.push({
        id: "account",
        label: `Conta: ${account?.name || filterAccount}`,
        value: filterAccount,
        color: account?.color,
        onRemove: () => setFilterAccount("all"),
      });
    }

    if (filterCategory !== "all") {
      const category = categories.find((c) => c.id === filterCategory);
      chips.push({
        id: "category",
        label: `Categoria: ${category?.name || filterCategory}`,
        value: filterCategory,
        color: category?.color,
        onRemove: () => setFilterCategory("all"),
      });
    }

    if (filterStatus !== "all") {
      const statusLabels = {
        completed: "Concluídas",
        pending: "Pendentes",
      };
      chips.push({
        id: "status",
        label: `Status: ${statusLabels[filterStatus as keyof typeof statusLabels]}`,
        value: filterStatus,
        onRemove: () => setFilterStatus("all"),
      });
    }

    if (dateFilter !== "all") {
      const periodLabels = {
        current_month: "Mês Atual",
        month_picker: "Navegar por Mês",
        custom: "Personalizado",
      };
      chips.push({
        id: "period",
        label: `Período: ${periodLabels[dateFilter as keyof typeof periodLabels]}`,
        value: dateFilter,
        onRemove: () => setDateFilter("all"),
      });
    }

    return chips;
  }, [searchTerm, filterType, filterAccount, filterCategory, filterStatus, dateFilter, accounts, categories]);

  const clearAllFilters = () => {
    setSearchTerm("");
    setFilterType("all");
    setFilterAccount("all");
    setFilterCategory("all");
    setFilterStatus("all");
    setDateFilter("all");
  };

  // Helper to check if charts have non-zero values
  const showMonthlyChart = useMemo(() => {
    return monthlyData.some(d => d.receitas !== 0 || d.despesas !== 0 || d.saldo !== 0);
  }, [monthlyData]);

  const showIncomeChart = incomeData.length > 0;
  const showExpenseChart = expenseData.length > 0;

  return (
    <div ref={contentRef} className="spacing-responsive-md fade-in pb-6 sm:pb-8">
      {/* Summary Cards */}
      <div className="analytics-section grid grid-cols-2 md:grid-cols-2 lg:grid-cols-3 gap-4">
        <Card className="financial-card">
          <CardContent className="p-2 sm:p-3">
            <div className="flex flex-col items-center gap-2 text-center">
              <div className="w-12 h-12 rounded-full bg-success/10 flex items-center justify-center">
                <TrendingUp className="h-6 w-6 text-success" />
              </div>
              <div>
                <p className="text-caption font-medium">Receitas</p>
                <p className="text-caption text-muted-foreground">Período filtrado</p>
              </div>
              <div className="balance-text balance-positive">
                {formatCurrency(totalsByType.income * 100)}
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="financial-card">
          <CardContent className="p-2 sm:p-3">
            <div className="flex flex-col items-center gap-2 text-center">
              <div className="w-12 h-12 rounded-full bg-destructive/10 flex items-center justify-center">
                <TrendingDown className="h-6 w-6 text-destructive" />
              </div>
              <div>
                <p className="text-caption font-medium">Despesas</p>
                <p className="text-caption text-muted-foreground">Período filtrado</p>
              </div>
              <div className="balance-text balance-negative">
                {formatCurrency(totalsByType.expenses * 100)}
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="financial-card col-span-2 md:col-span-2 lg:col-span-1">
          <CardContent className="p-2 sm:p-3">
            <div className="flex flex-col items-center gap-2 text-center">
              <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center">
                <BarChart3 className="h-6 w-6 text-primary" />
              </div>
              <div>
                <p className="text-caption font-medium">Saldo Líquido</p>
                <p className="text-caption text-muted-foreground">Período filtrado</p>
              </div>
              <div className={`balance-text ${
                totalsByType.income - totalsByType.expenses >= 0 ? "balance-positive" : "balance-negative"
              }`}>
                {formatCurrency((totalsByType.income - totalsByType.expenses) * 100)}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <Card className="mt-6 sm:mt-8">
        <CardContent className="p-4 space-y-4">
          <div className="flex flex-col gap-4">
            {/* Filter button and active chips */}
            <div className="flex flex-wrap items-center gap-3">
              <AnalyticsFilterDialog
                open={filterDialogOpen}
                onOpenChange={setFilterDialogOpen}
                filterType={filterType}
                onFilterTypeChange={(value) => setFilterType(value as typeof filterType)}
                filterStatus={filterStatus}
                onFilterStatusChange={(value) => setFilterStatus(value as typeof filterStatus)}
                filterAccount={filterAccount}
                onFilterAccountChange={setFilterAccount}
                filterCategory={filterCategory}
                onFilterCategoryChange={setFilterCategory}
                dateFilter={dateFilter}
                onDateFilterChange={(value) => setDateFilter(value as typeof dateFilter)}
                customStartDate={customStartDate}
                onCustomStartDateChange={setCustomStartDate}
                customEndDate={customEndDate}
                onCustomEndDateChange={setCustomEndDate}
                accounts={accounts}
                categories={categories}
                activeFiltersCount={filterChips.length}
              />
              
              <TransactionFilterChips
                chips={filterChips}
                onClearAll={clearAllFilters}
              />
            </div>

            {/* Search and Period Filter */}
            <div className="flex flex-col sm:flex-row gap-3">
              {/* Search */}
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Buscar transações..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-10"
                />
              </div>

              {/* Period Navigation - visível apenas quando selecionado */}
              {dateFilter === "month_picker" && (
                <div className="flex items-center gap-2 px-3 border border-input rounded-md bg-background min-w-[220px]">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setSelectedMonth(subMonths(selectedMonth, 1))}
                    className="h-8 w-8 p-0 flex-shrink-0"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <span className="flex-1 text-center text-sm font-medium">
                    {format(selectedMonth, "MMM/yyyy", { locale: ptBR })}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setSelectedMonth(addMonths(selectedMonth, 1))}
                    className="h-8 w-8 p-0 flex-shrink-0"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              )}

              {/* Custom Date Range Display */}
              {dateFilter === "custom" && customStartDate && customEndDate && (
                <div className="flex items-center gap-2 px-3 border border-input rounded-md bg-background min-w-[220px]">
                  <span className="text-sm font-medium whitespace-nowrap">
                    {format(customStartDate, "dd/MM/yyyy", { locale: ptBR })} - {format(customEndDate, "dd/MM/yyyy", { locale: ptBR })}
                  </span>
                </div>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Charts Grid */}
      <div className="analytics-section grid grid-cols-1 gap-6 sm:gap-8 mt-6 sm:mt-8">
        {/* Monthly Trend */}
        {showMonthlyChart && (
        <Card className="financial-card">
          <CardHeader className="px-3 pt-3 pb-2 sm:px-4 sm:pt-4">
            <CardTitle className="text-headline flex items-center gap-2">
              <TrendingUp className="h-4 w-4 sm:h-5 sm:w-5" />
              Evolução Mensal - Receitas vs Despesas
            </CardTitle>
          </CardHeader>
          <CardContent className="p-2 sm:p-3">
            <div className="relative w-full">
              <ChartContainer
                config={chartConfig}
                className={`${chartHeight} w-full overflow-hidden`}
              >
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={monthlyData}
                    margin={{
                      top: 20,
                      right: isMobile ? 15 : 240,
                      bottom: isMobile ? 0 : 30,
                      left: isMobile ? 0 : 20
                    }}
                  >
                    <XAxis
                      dataKey="month"
                      {...getBarChartAxisProps(responsiveConfig).xAxis}
                      height={isMobile ? 45 : undefined}
                    />
                    <YAxis
                      tickFormatter={(value) =>
                        formatCurrencyForAxis(value, isMobile)
                      }
                      {...getBarChartAxisProps(responsiveConfig).yAxis}
                      width={isMobile ? 35 : 60}
                    />
                    <ReferenceLine y={0} stroke="hsl(var(--foreground))" strokeOpacity={0.5} />
                    <ChartTooltip
                      content={<ChartTooltipContent />}
                      formatter={monthlyTooltipFormatter}
                      labelFormatter={(label) => `Mês de ${label}`}
                    />

                    {/* Barras de Receitas com cor sólida */}
                    <Bar
                      dataKey="receitas"
                      fill="hsl(var(--success))"
                      radius={[4, 4, 0, 0]}
                      name="Receitas"
                      onMouseEnter={() => setActiveMonthlyKey('receitas')}
                      onMouseLeave={() => setActiveMonthlyKey(null)}
                      onClick={() => setActiveMonthlyKey(activeMonthlyKey === 'receitas' ? null : 'receitas')}
                      fillOpacity={activeMonthlyKey !== null && activeMonthlyKey !== 'receitas' ? 0.3 : 1}
                      style={{
                        transition: 'fill-opacity 0.3s ease',
                        cursor: 'pointer'
                      }}
                    />

                    {/* Barras de Despesas com cor sólida */}
                    <Bar
                      dataKey="despesas"
                      fill="hsl(var(--destructive))"
                      radius={[4, 4, 0, 0]}
                      name="Despesas"
                      onMouseEnter={() => setActiveMonthlyKey('despesas')}
                      onMouseLeave={() => setActiveMonthlyKey(null)}
                      onClick={() => setActiveMonthlyKey(activeMonthlyKey === 'despesas' ? null : 'despesas')}
                      fillOpacity={activeMonthlyKey !== null && activeMonthlyKey !== 'despesas' ? 0.3 : 1}
                      style={{
                        transition: 'fill-opacity 0.3s ease',
                        cursor: 'pointer'
                      }}
                    />

                    {/* Linha de saldo com pontos condicionais */}
                    <Line
                      type="monotone"
                      dataKey="saldo"
                      stroke="hsl(var(--primary))"
                      strokeWidth={isMobile ? 2 : 3}
                      dot={renderMonthlyDot}
                      activeDot={{
                        r: isMobile ? 5 : 6,
                        strokeWidth: 2,
                        fill: "hsl(var(--primary))",
                        stroke: "hsl(var(--background))",
                      }}
                      connectNulls={false}
                      name="Saldo Acumulado"
                      onMouseEnter={() => setActiveMonthlyKey('saldo')}
                      onMouseLeave={() => setActiveMonthlyKey(null)}
                      onClick={() => setActiveMonthlyKey(activeMonthlyKey === 'saldo' ? null : 'saldo')}
                      strokeOpacity={activeMonthlyKey !== null && activeMonthlyKey !== 'saldo' ? 0.3 : 1}
                      style={{
                        transition: 'stroke-opacity 0.3s ease',
                        cursor: 'pointer'
                      }}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </ChartContainer>

              {/* Legenda - desktop/tablet (dentro do container) */}
              {!isMobile && (
                <div 
                  className="flex flex-col gap-2 px-4 absolute right-2 top-1/2 -translate-y-1/2 z-10"
                  style={{ maxWidth: "38%" }}
                >
                  {Object.entries(chartConfig).map(([key, config]) => {
                    const value = key === 'receitas' ? totalsByType.income :
                                  key === 'despesas' ? totalsByType.expenses :
                                  (monthlyData.length > 0 ? monthlyData[monthlyData.length - 1].saldo : 0);
                    
                    const textColor = key === 'receitas' ? 'text-success' :
                                      key === 'despesas' ? 'text-destructive' :
                                      value >= 0 ? 'text-success' : 'text-destructive';

                    return (
                      <div 
                        key={`legend-monthly-desktop-${key}`} 
                        className={cn(
                          "flex items-center justify-between gap-2 text-caption transition-all duration-200 cursor-pointer rounded px-1",
                          activeMonthlyKey === key ? "bg-muted/50 scale-105 font-medium" : "",
                          activeMonthlyKey !== null && activeMonthlyKey !== key ? "opacity-30" : "opacity-100"
                        )}
                        onMouseEnter={() => setActiveMonthlyKey(key)}
                        onMouseLeave={() => setActiveMonthlyKey(null)}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <div 
                            className="w-3 h-3 rounded-full flex-shrink-0" 
                            style={{ backgroundColor: config.color }}
                          />
                          <span className="truncate text-foreground">
                            {config.label}
                          </span>
                        </div>
                        <span className={`font-medium flex-shrink-0 ${textColor}`}>
                          {formatCurrency(value * 100)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Legenda - mobile (abaixo do gráfico) */}
            {isMobile && (
              <div className="mt-4 flex flex-col gap-2 px-2">
                  {Object.entries(chartConfig).map(([key, config]) => {
                  const value = key === 'receitas' ? totalsByType.income :
                                key === 'despesas' ? totalsByType.expenses :
                                (monthlyData.length > 0 ? monthlyData[monthlyData.length - 1].saldo : 0);
                  
                  const textColor = key === 'receitas' ? 'text-success' :
                                    key === 'despesas' ? 'text-destructive' :
                                    value >= 0 ? 'text-success' : 'text-destructive';                  return (
                    <div 
                      key={`legend-monthly-mobile-${key}`} 
                      className={cn(
                        "flex items-center justify-between gap-2 text-caption transition-all duration-200 cursor-pointer rounded px-1",
                        activeMonthlyKey === key ? "bg-muted/50 scale-105 font-medium" : "",
                        activeMonthlyKey !== null && activeMonthlyKey !== key ? "opacity-30" : "opacity-100"
                      )}
                      onClick={() => setActiveMonthlyKey(activeMonthlyKey === key ? null : key)}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <div 
                          className="w-3 h-3 rounded-full flex-shrink-0" 
                          style={{ backgroundColor: config.color }}
                        />
                        <span className="truncate text-foreground">
                          {config.label}
                        </span>
                      </div>
                      <span className={`font-medium flex-shrink-0 ${textColor}`}>
                        {formatCurrency(value * 100)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
        )}

        {showIncomeChart && (
          <CategoryPieChartCard
            title="Receitas por Categoria"
            data={incomeData}
            emptyText="Nenhuma receita encontrada para o período selecionado"
            chartConfig={categoryChartConfig}
            chartHeight={chartHeight}
            isMobile={isMobile}
            outerRadius={responsiveConfig.outerRadius}
          />
        )}

        {showExpenseChart && (
          <CategoryPieChartCard
            title="Despesas por Categoria"
            data={expenseData}
            emptyText="Nenhuma despesa encontrada para o período selecionado"
            chartConfig={categoryChartConfig}
            chartHeight={chartHeight}
            isMobile={isMobile}
            outerRadius={responsiveConfig.outerRadius}
          />
        )}

        {accountCharts.filter((c) => hasNonZero(c.data)).map((c) => (
          <AccountBarChartCard
            key={c.key}
            title={c.title}
            data={c.data}
            variant={c.variant}
            tooltipLabel={c.tooltipLabel}
            chartHeight={chartHeight}
            isMobile={isMobile}
          />
        ))}
      </div>


      {/* Expense Details Table */}
      {showExpenseChart && (
        <CategoryReportCard
          shortTitle="Detalhes - Despesas"
          title="Detalhes por Categoria - Despesas"
          data={expenseData}
          emptyText="Nenhuma despesa no período selecionado"
        />
      )}

      {/* Income Details Table */}
      {showIncomeChart && (
        <CategoryReportCard
          shortTitle="Detalhes - Receitas"
          title="Detalhes por Categoria - Receitas"
          data={incomeData}
          emptyText="Nenhuma receita no período selecionado"
        />
      )}
    </div>
  );
}

