import { useState, useMemo } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useToast } from "@/hooks/use-toast";
import { useQueryInvalidation } from "@/hooks/useQueryInvalidation";
import { logger } from "@/lib/logger";
import { formatCurrency } from "@/lib/formatters";
import { loadXLSX } from "@/lib/lazyImports";
import { Upload, FileSpreadsheet, AlertCircle, Download } from "lucide-react";
import { ImportSummaryCards } from "@/components/import/ImportSummaryCards";
import { ImportPreviewItem, PreviewField } from "@/components/import/ImportPreviewItem";
import type { Category } from "@/types";
import {
  TEMPLATE_COLUMN_WIDTHS,
  buildTemplateRows,
  selectToCreate,
  selectToReplaceIds,
  summarize,
  validateFixedRow,
  type DuplicateResolution,
  type ExistingFixedTransaction,
  type ImportedFixedTransaction,
} from "@/lib/import/fixedImport";
import { importFixedTransactions, loadExistingFixed } from "@/lib/import/fixedImportService";

interface Account {
  id: string;
  name: string;
  type: "checking" | "savings" | "credit" | "investment";
}

interface ImportFixedTransactionsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImportComplete: () => void;
  accounts: Account[];
  categories: Category[];
}

/**
 * Importação de transações fixas por planilha Excel.
 * Regras puras em lib/import/fixedImport.ts; gravação em lib/import/fixedImportService.ts.
 */
export function ImportFixedTransactionsModal({
  open,
  onOpenChange,
  onImportComplete,
  accounts,
  categories,
}: ImportFixedTransactionsModalProps) {
  const [file, setFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [importedData, setImportedData] = useState<ImportedFixedTransaction[]>([]);
  const [excludedIndexes, setExcludedIndexes] = useState<Set<number>>(new Set());
  const [existingTransactions, setExistingTransactions] = useState<ExistingFixedTransaction[]>([]);
  const { toast } = useToast();
  const { invalidateTransactions } = useQueryInvalidation();

  const resetState = (): void => {
    setFile(null);
    setImportedData([]);
    setExcludedIndexes(new Set());
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (!selectedFile) {return;}

    if (!selectedFile.name.match(/\.(xlsx|xls)$/)) {
      toast({
        title: "Arquivo inválido",
        description: "Selecione um arquivo Excel (.xlsx ou .xls)",
        variant: "destructive",
      });
      return;
    }

    setFile(selectedFile);
    setIsProcessing(true);

    try {
      const existing = await loadExistingFixed();
      setExistingTransactions(existing);

      const XLSX = await loadXLSX();
      const workbook = XLSX.read(await selectedFile.arrayBuffer(), { type: 'array' });
      const rawData = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);

      if (rawData.length === 0) {
        toast({
          title: "Arquivo vazio",
          description: "O arquivo não contém dados para importar",
          variant: "destructive",
        });
        return;
      }

      const ctx = { accounts, categories, existing };
      const validatedData = rawData.map((row) => validateFixedRow(row as Record<string, unknown>, ctx));
      setImportedData(validatedData);

      const s = summarize(validatedData);
      toast({
        title: "Arquivo processado",
        description: `${s.new} novas, ${s.duplicates} duplicadas, ${s.invalid} com erros`,
      });
    } catch (error) {
      logger.error("Error processing file:", error);
      toast({
        title: "Erro ao processar arquivo",
        description: "Verifique o formato e tente novamente",
        variant: "destructive",
      });
    } finally {
      setIsProcessing(false);
    }
  };

  const downloadTemplate = async () => {
    try {
      const XLSX = await loadXLSX();
      const ws = XLSX.utils.json_to_sheet(buildTemplateRows(accounts[0]?.name));
      ws['!cols'] = TEMPLATE_COLUMN_WIDTHS;
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Lançamentos Fixos");
      XLSX.writeFile(wb, 'modelo-lancamentos-fixos.xlsx');

      toast({
        title: "Modelo baixado",
        description: "O arquivo modelo foi baixado com sucesso",
      });
    } catch (error) {
      logger.error("Error downloading template:", error);
      toast({
        title: "Erro ao baixar modelo",
        description: "Não foi possível baixar o modelo de importação",
        variant: "destructive",
      });
    }
  };

  const handleImport = async () => {
    const toCreate = selectToCreate(importedData, excludedIndexes);
    const toReplaceIds = selectToReplaceIds(importedData, excludedIndexes);

    if (toCreate.length === 0 && toReplaceIds.length === 0) {
      toast({
        title: "Nenhum lançamento para importar",
        description: "Selecione pelo menos um lançamento válido",
        variant: "destructive",
      });
      return;
    }

    setImporting(true);
    try {
      const { successCount, errorCount } = await importFixedTransactions({
        toCreate,
        toReplaceIds,
        existing: existingTransactions,
      });

      toast({
        title: successCount > 0 ? "Importação concluída" : "Erro na importação",
        description: `${successCount} lançamento(s) importado(s)${errorCount > 0 ? `, ${errorCount} com erro` : ''}`,
        variant: errorCount > 0 && successCount === 0 ? "destructive" : "default",
      });

      if (successCount > 0) {
        await invalidateTransactions();
        onImportComplete();
        resetState();
        onOpenChange(false);
      }
    } catch (error) {
      logger.error("Error importing fixed transactions:", error);
      toast({
        title: "Erro ao importar",
        description: error instanceof Error ? error.message : "Não foi possível importar os lançamentos",
        variant: "destructive",
      });
    } finally {
      setImporting(false);
    }
  };

  const handleCancel = () => {
    resetState();
    onOpenChange(false);
  };

  const handleToggleExclude = (index: number) => {
    setExcludedIndexes(prev => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  };

  const handleResolutionChange = (rowIndex: number, resolution: DuplicateResolution) => {
    setImportedData(prev => prev.map((row, idx) => (idx === rowIndex ? { ...row, resolution } : row)));
  };

  const summary = useMemo(() => summarize(importedData, excludedIndexes), [importedData, excludedIndexes]);
  const transactionsToImportCount = useMemo(
    () => selectToCreate(importedData, excludedIndexes).length,
    [importedData, excludedIndexes],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="lg:max-w-4xl max-h-[90vh] overflow-hidden flex flex-col"
        onInteractOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => e.preventDefault()}
      >
        <DialogHeader className="pb-4">
          <DialogTitle className="flex items-center gap-2">
            <Upload className="h-5 w-5" />
            Importar Lançamentos Fixos
          </DialogTitle>
          <DialogDescription>
            Importe lançamentos fixos em lote a partir de um arquivo Excel
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-auto space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Selecionar Arquivo</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-3">
                <Input
                  type="file"
                  accept=".xlsx,.xls"
                  onChange={handleFileChange}
                  disabled={importing || isProcessing}
                  className="cursor-pointer"
                />
                {file && (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground p-2 bg-muted rounded-md">
                    <FileSpreadsheet className="h-4 w-4 flex-shrink-0" />
                    <span className="min-w-0 break-words">{file.name}</span>
                  </div>
                )}
              </div>

              <Alert>
                <AlertCircle className="h-4 w-4 flex-shrink-0" />
                <AlertDescription>
                  <div className="space-y-3">
                    <div>
                      <p className="font-medium text-sm mb-2">Formato esperado:</p>
                      <ul className="text-xs space-y-1 list-disc list-inside text-muted-foreground">
                        <li><strong>Descrição:</strong> Nome do lançamento fixo</li>
                        <li><strong>Valor:</strong> Valor numérico (ex: 1500.00)</li>
                        <li><strong>Tipo:</strong> Receita ou Despesa</li>
                        <li><strong>Conta:</strong> Nome da conta (deve existir)</li>
                        <li><strong>Categoria:</strong> Categoria do lançamento</li>
                        <li><strong>Dia do Mês:</strong> Número de 1 a 31</li>
                        <li><strong>Valor previsto:</strong> Sim ou Não (opcional; a coluna antiga "Provisão" também é aceita)</li>
                      </ul>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={downloadTemplate}
                      className="h-auto min-h-9 w-full whitespace-normal md:h-auto sm:w-auto"
                      disabled={importing || isProcessing}
                    >
                      <Download className="h-4 w-4 mr-2" />
                      Baixar Modelo de Exemplo
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            </CardContent>
          </Card>

          {importedData.length > 0 && <ImportSummaryCards summary={summary} />}

          {importedData.length > 0 && summary.duplicates > 0 && (
            <Alert className="border-amber-500 bg-amber-50 dark:bg-amber-950/30">
              <AlertCircle className="h-5 w-5 text-amber-600" />
              <AlertDescription className="text-amber-900 dark:text-amber-200">
                <div className="space-y-2">
                  <p className="font-semibold text-base">
                    Duplicatas Encontradas: {summary.duplicates} lançamentos fixos
                  </p>
                  <p className="text-sm">
                    Para cada item duplicado, escolha uma ação clicando no menu ao lado: <strong>Pular</strong> (ignorar), <strong>Adicionar</strong> (criar novo) ou <strong>Substituir</strong> (sobrescrever existente).
                  </p>
                </div>
              </AlertDescription>
            </Alert>
          )}

          {importedData.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Prévia dos Lançamentos Fixos ({importedData.length} total)</CardTitle>
              </CardHeader>
              <CardContent className="p-4">
                <div className="max-h-96 overflow-y-auto space-y-3">
                  {importedData.map((transaction, index) => (
                    <ImportPreviewItem
                      key={index}
                      row={transaction}
                      isExcluded={excludedIndexes.has(index)}
                      onToggleExclude={() => handleToggleExclude(index)}
                      onResolutionChange={(resolution) => handleResolutionChange(index, resolution)}
                    >
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                        <PreviewField label="Valor">{formatCurrency(Math.round(transaction.valor * 100))}</PreviewField>
                        <PreviewField label="Dia">{transaction.diaDoMes}</PreviewField>
                        <PreviewField label="Tipo" className="capitalize">{transaction.tipo}</PreviewField>
                        <PreviewField label="Conta">{transaction.conta}</PreviewField>
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-xs pt-1 border-t">
                        {transaction.categoria && (
                          <PreviewField label="Categoria" strong={false}>
                            {transaction.categoria}
                          </PreviewField>
                        )}
                        <PreviewField label="Valor previsto" strong={false}>{transaction.isProvision ? 'Sim' : 'Não'}</PreviewField>
                      </div>
                    </ImportPreviewItem>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}
        </div>

        <div className="flex justify-end gap-3 pt-4 border-t">
          <Button variant="outline" onClick={handleCancel} disabled={importing || isProcessing}>
            Cancelar
          </Button>
          <Button
            onClick={handleImport}
            disabled={transactionsToImportCount === 0 || importing || isProcessing}
          >
            Importar {transactionsToImportCount} lançamento{transactionsToImportCount !== 1 ? 's' : ''}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
