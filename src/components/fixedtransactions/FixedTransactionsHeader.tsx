import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Plus, Upload, FileDown, CalendarPlus, FileText, Loader2 } from "lucide-react";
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
import { useQueryInvalidation } from "@/hooks/useQueryInvalidation";
import { notifyFixedTransactionsChange } from "@/hooks/useFixedTransactions";
import { generateNext12MonthsForAll } from "@/lib/fixedGeneration";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { loadXLSX } from "@/lib/lazyImports";
import { buildFixedExportRows } from "@/lib/fixed/fixedView";
import { countPendingChildren } from "@/lib/fixed/fixedSeriesService";
import { logger } from "@/lib/logger";
import type { Transaction, Account } from "@/types";
import { toLocalDateString } from '@/lib/dateUtils';

interface FixedTransactionsHeaderProps {
  onAddFixedTransaction: () => void;
  onImport?: () => void;
  onExportPDF?: () => void;
  transactions?: Transaction[];
  accounts?: Account[];
  isHeaderVersion?: boolean;
}

export function FixedTransactionsHeader({
  onAddFixedTransaction,
  onImport,
  onExportPDF,
  transactions = [],
  accounts = [],
  isHeaderVersion = false,
}: FixedTransactionsHeaderProps) {
  const { user } = useAuth();
  const { toast } = useToast();
  const { invalidateTransactions } = useQueryInvalidation();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const isGenerating = progress !== null;

  /** Gera os próximos 12 meses de TODOS os lançamentos do Planejamento. */
  const handleGenerateAll = async () => {
    setConfirmOpen(false);
    if (!user || transactions.length === 0) {return;}

    setProgress({ done: 0, total: transactions.length });
    try {
      const summary = await generateNext12MonthsForAll(
        transactions,
        user.id,
        (done, total) => setProgress({ done, total }),
      );

      await invalidateTransactions();
      notifyFixedTransactionsChange();

      const ok = summary.parents - summary.failed.length - summary.skipped;
      if (summary.failed.length === 0) {
        toast({
          title: "Planejamento gerado",
          description: `${summary.generated} lançamentos criados (12 meses para ${ok} lançamento(s) fixo(s)).`
            + (summary.skipped ? ` ${summary.skipped} ainda não sincronizado(s) foram ignorados.` : ""),
        });
      } else {
        toast({
          title: "Planejamento gerado com falhas",
          description: `${summary.generated} lançamentos criados. Falharam: ${summary.failed.map((f) => f.description).join(", ")}.`,
          variant: "destructive",
        });
      }
    } catch (error) {
      logger.error("Error generating all fixed transactions:", error);
      toast({
        title: "Erro ao gerar planejamento",
        description: "Não foi possível gerar os próximos 12 meses.",
        variant: "destructive",
      });
    } finally {
      setProgress(null);
    }
  };

  const handleExportToExcel = async () => {
    try {
      if (!user) {return;}

      // Ocorrências pendentes de todas as séries numa consulta (antes: uma por série)
      const pendingCounts = await countPendingChildren(transactions.map((t) => t.id));
      const exportData = buildFixedExportRows(transactions, accounts, pendingCounts);

      const XLSX = await loadXLSX();
      const ws = XLSX.utils.json_to_sheet(exportData);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Planejamento");
      
      const fileName = `lancamentos_fixos_${toLocalDateString(new Date())}.xlsx`;
      XLSX.writeFile(wb, fileName);

      toast({
        title: "Exportação concluída",
        description: `${exportData.length} lançamento(s) fixo(s) exportado(s) com sucesso.`,
      });
    } catch (error) {
      logger.error("Error exporting fixed transactions:", error);
      toast({
        title: "Erro ao exportar",
        description: "Não foi possível exportar os lançamentos fixos.",
        variant: "destructive",
      });
    }
  };

  if (!isHeaderVersion) {
    return null;
  }

  return (
    <div className="flex items-center gap-2">
      {onImport && (
        <Button
          onClick={onImport}
          variant="outline"
          size="sm"
          className="gap-1.5 apple-interaction h-11 min-w-11 md:h-8 md:min-w-0 text-xs"
          title="Importar"
          aria-label="Importar"
        >
          <Upload className="h-3.5 w-3.5" />
          <span className="hidden lg:inline">Importar</span>
        </Button>
      )}
      <Button
        onClick={handleExportToExcel}
        variant="outline"
        size="sm"
        className="gap-1.5 apple-interaction h-11 min-w-11 md:h-8 md:min-w-0 text-xs"
        disabled={transactions.length === 0}
        title="Exportar"
      >
        <FileDown className="h-3.5 w-3.5" />
        <span className="hidden md:inline">Exportar</span>
      </Button>
      {onExportPDF && (
        <Button
          onClick={onExportPDF}
          variant="outline"
          size="sm"
          className="gap-1.5 apple-interaction h-11 min-w-11 md:h-8 md:min-w-0 text-xs"
          disabled={transactions.length === 0}
          title="Exportar PDF"
          aria-label="Exportar PDF"
        >
          <FileText className="h-3.5 w-3.5" />
          <span className="hidden lg:inline">Exportar PDF</span>
        </Button>
      )}
      <Button
        onClick={() => setConfirmOpen(true)}
        variant="outline"
        size="sm"
        className="gap-1.5 apple-interaction h-11 min-w-11 md:h-8 md:min-w-0 text-xs"
        disabled={transactions.length === 0 || isGenerating}
        title="Gerar os próximos 12 meses de todos os lançamentos"
      >
        {isGenerating ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <CalendarPlus className="h-3.5 w-3.5" />
        )}
        <span className="hidden md:inline">
          {progress ? `Gerando ${progress.done}/${progress.total}` : "Gerar 12 meses"}
        </span>
      </Button>
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Gerar os próximos 12 meses?</AlertDialogTitle>
            <AlertDialogDescription>
              Serão gerados 12 meses para cada um dos {transactions.length} lançamento(s) do
              Planejamento, sempre a partir do mês seguinte ao último já gerado de cada um.
              Rodar de novo gera mais 12 meses à frente.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleGenerateAll}>Gerar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Button
        onClick={onAddFixedTransaction}
        variant="default"
        size="sm"
        data-topbar-primary
        className="gap-1.5 apple-interaction h-11 min-w-11 md:h-8 md:min-w-0 text-xs"
        title="Adicionar Lançamento Fixo"
      >
        <Plus className="h-3.5 w-3.5" />
        <span className="hidden md:inline">Adicionar</span>
      </Button>
    </div>
  );
}
