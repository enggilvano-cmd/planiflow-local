import { useState, useMemo, useRef, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Upload, FileSpreadsheet, AlertCircle } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { logger } from "@/lib/logger";
import { formatCurrency } from "@/lib/formatters";
import { loadXLSX } from "@/lib/lazyImports";
import type { ImportTransactionData } from '@/types';
import { ImportSummaryCards } from "@/components/import/ImportSummaryCards";
import { ImportPreviewItem, PreviewField } from "@/components/import/ImportPreviewItem";
import { selectToCreate, selectToReplaceIds, summarize, type DuplicateResolution } from "@/lib/import/fixedImport";
import {
  TX_TEMPLATE_COLUMN_WIDTHS,
  buildTransactionTemplateRows,
  filterPreview,
  missingRequiredHeaders,
  toImportData,
  validateTransactionRow,
  type ImportedTransaction,
  type PreviewFilter,
  type TransactionImportContext,
} from "@/lib/import/transactionImport";

interface Account {
  id: string;
  name: string;
  type: "checking" | "savings" | "credit" | "investment" | "meal_voucher";
  balance: number;
  color: string;
}

interface Transaction {
  id: string;
  description: string;
  amount: number;
  date: Date | string;
  type: "income" | "expense" | "transfer";
  account_id: string;
  status: "pending" | "completed";
}

interface ImportTransactionsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  transactions: Transaction[];
  accounts: Account[];
  onImportTransactions: (transactions: ImportTransactionData[], transactionsToReplace: string[]) => void;
}

const CHUNK_SIZE = 100;   // linhas validadas por vez, liberando a tela entre os blocos
const SCROLL_DELAY_MS = 100;

const STATUS_LABEL: Record<string, string> = { completed: 'Concluída', pending: 'Pendente' };

const FILTERS: { key: PreviewFilter; label: (s: ReturnType<typeof summarize>, total: number) => string }[] = [
  { key: 'all', label: (_s, total) => `Todas (${total})` },
  { key: 'valid', label: (s) => `Válidas (${s.new})` },
  { key: 'invalid', label: (s) => `Com Erros (${s.invalid})` },
  { key: 'transfers', label: () => 'Transferências' },
];

/** Lê a 1ª aba da planilha e confere as colunas obrigatórias. */
async function readSheet(file: File): Promise<unknown[]> {
  const XLSX = await loadXLSX();
  const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const rawData = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { defval: '' });

  if (!Array.isArray(rawData) || rawData.length === 0) {
    throw new Error('O arquivo está vazio ou não contém dados válidos.');
  }
  const missing = missingRequiredHeaders(Object.keys(rawData[0] as object));
  if (missing.length > 0) {
    throw new Error(`Colunas obrigatórias ausentes: ${missing.join(', ')}`);
  }
  return rawData;
}

/**
 * Importação de transações por planilha Excel.
 * Regras puras em lib/import/transactionImport.ts; a gravação fica com quem
 * recebe onImportTransactions (useImportMutations).
 */
export function ImportTransactionsModal({
  open,
  onOpenChange,
  transactions,
  accounts,
  onImportTransactions,
}: ImportTransactionsModalProps) {
  const [file, setFile] = useState<File | null>(null);
  const [importedData, setImportedData] = useState<ImportedTransaction[]>([]);
  const [excludedIndexes, setExcludedIndexes] = useState<Set<number>>(new Set());
  const [isProcessing, setIsProcessing] = useState(false);
  const [processingProgress, setProcessingProgress] = useState(0);
  const [processingStatus, setProcessingStatus] = useState<string>('');
  const [filterType, setFilterType] = useState<PreviewFilter>('all');
  const { toast } = useToast();
  const previewSectionRef = useRef<HTMLDivElement>(null);

  // Rola até a prévia depois de processar
  useEffect(() => {
    if (importedData.length > 0 && previewSectionRef.current) {
      setTimeout(() => {
        previewSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, SCROLL_DELAY_MS);
    }
  }, [importedData.length]);

  const resetState = (): void => {
    setFile(null);
    setImportedData([]);
    setExcludedIndexes(new Set());
  };

  /** Valida em blocos para não travar a tela em planilhas grandes. */
  const validateInChunks = async (rawData: unknown[]): Promise<ImportedTransaction[]> => {
    const ctx: TransactionImportContext = { accounts, transactions, matchedIds: new Set() };
    const results: ImportedTransaction[] = [];
    const totalChunks = Math.ceil(rawData.length / CHUNK_SIZE);

    for (let i = 0; i < rawData.length; i += CHUNK_SIZE) {
      setProcessingStatus(`Processando ${i + 1}-${Math.min(i + CHUNK_SIZE, rawData.length)} de ${rawData.length} lançamentos...`);
      setProcessingProgress(((Math.floor(i / CHUNK_SIZE) + 1) / totalChunks) * 100);
      results.push(...rawData.slice(i, i + CHUNK_SIZE).map((row) => validateTransactionRow(row as Record<string, unknown>, ctx)));
      await new Promise((resolve) => { setTimeout(resolve, 0); });
    }
    return results;
  };

  const handleFileSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = event.target.files?.[0];
    if (!selectedFile) {return;}

    if (!selectedFile.name.match(/\.(xlsx|xls)$/)) {
      toast({
        title: 'Erro',
        description: 'Arquivo inválido. Selecione um arquivo Excel (.xlsx ou .xls)',
        variant: "destructive"
      });
      return;
    }

    setFile(selectedFile);
    setIsProcessing(true);
    setProcessingProgress(0);
    setProcessingStatus('Lendo arquivo...');

    try {
      const rawData = await readSheet(selectedFile);
      logger.info(`[ImportTx] Iniciando processamento de ${rawData.length} transações`);

      const validatedData = await validateInChunks(rawData);
      setImportedData(validatedData);

      const s = summarize(validatedData);
      toast({
        title: 'Arquivo processado',
        description: `Encontradas: ${s.new} novas, ${s.duplicates} duplicadas, ${s.invalid} com erros`,
      });
    } catch (error) {
      toast({
        title: 'Erro ao processar arquivo',
        description: error instanceof Error ? error.message : 'Erro desconhecido',
        variant: "destructive"
      });
    } finally {
      setIsProcessing(false);
      setProcessingProgress(0);
      setProcessingStatus('');
    }
  };

  const handleImport = () => {
    const toAdd = selectToCreate(importedData, excludedIndexes).map(toImportData);
    const toReplaceIds = selectToReplaceIds(importedData, excludedIndexes);

    if (toAdd.length === 0 && toReplaceIds.length === 0) {
      toast({
        title: 'Erro',
        description: 'Nenhum item válido para importar',
        variant: "destructive",
      });
      return;
    }

    onImportTransactions(toAdd, toReplaceIds);
    toast({
      title: 'Sucesso',
      description: `${toAdd.length} lançamento(s) importado(s) com sucesso`,
    });
    resetState();
    onOpenChange(false);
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

  // Se carregar a biblioteca de planilhas falhar (ex.: offline sem cache), avisa
  const downloadTemplate = async () => {
    try {
      const XLSX = await loadXLSX();
      const ws = XLSX.utils.json_to_sheet(buildTransactionTemplateRows(accounts));
      ws['!cols'] = TX_TEMPLATE_COLUMN_WIDTHS;
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Modelo");
      XLSX.writeFile(wb, 'modelo-importacao-lancamentos.xlsx');
      toast({
        title: 'Sucesso',
        description: 'Modelo de exemplo baixado com sucesso',
      });
    } catch (error) {
      logger.error("Falha ao gerar o modelo de importação:", error);
      toast({
        title: "Não foi possível baixar o modelo",
        description: navigator.onLine ? "Tente novamente." : "Você está offline. Conecte-se e tente novamente.",
        variant: "destructive",
      });
    }
  };

  const summary = useMemo(() => summarize(importedData, excludedIndexes), [importedData, excludedIndexes]);
  const transactionsToImportCount = useMemo(
    () => selectToCreate(importedData, excludedIndexes).length,
    [importedData, excludedIndexes],
  );
  const filteredData = useMemo(() => filterPreview(importedData, filterType), [importedData, filterType]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="lg:max-w-4xl max-h-[90vh] overflow-hidden flex flex-col" onInteractOutside={(e) => e.preventDefault()} onEscapeKeyDown={(e) => e.preventDefault()}>
        <DialogHeader className="pb-4">
          <DialogTitle className="flex items-center gap-2">
            <Upload className="h-5 w-5" />
            Importar Lançamentos
          </DialogTitle>
          <DialogDescription>
            Importe lançamentos em lote a partir de um arquivo Excel
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-auto space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Selecionar Arquivo</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                <div className="space-y-3">
                  <Input
                    type="file"
                    accept=".xlsx,.xls"
                    onChange={handleFileSelect}
                    disabled={isProcessing}
                    className="cursor-pointer"
                  />
                  {file && (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <FileSpreadsheet className="h-4 w-4 shrink-0" />
                      <span className="min-w-0 break-words">{file.name}</span>
                    </div>
                  )}
                </div>

                {isProcessing && (
                  <div className="space-y-2">
                    <Progress value={processingProgress} className="w-full" />
                    <p className="text-sm text-muted-foreground text-center">
                      {processingStatus}
                    </p>
                  </div>
                )}

                <Alert>
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>
                    <div className="space-y-2">
                      <p><strong>Formato esperado:</strong> O arquivo deve ter as colunas:</p>
                      <ul className="list-disc list-inside text-sm space-y-1">
                        <li><strong>Data:</strong> dd/MM/yyyy (ex: 15/03/2024)</li>
                        <li><strong>Descrição:</strong> Descrição do lançamento</li>
                        <li><strong>Categoria:</strong> Categoria do lançamento</li>
                        <li><strong>Tipo:</strong> Receita, Despesa ou Transferência</li>
                        <li><strong>Conta:</strong> Nome da conta (deve existir no sistema)</li>
                        <li><strong>Valor:</strong> Valor numérico positivo</li>
                        <li><strong>Status:</strong> Concluída ou Pendente (opcional)</li>
                        <li><strong>Parcelas:</strong> Formato 1/3 (opcional)</li>
                      </ul>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={downloadTemplate}
                        className="mt-2"
                      >
                        Baixar Modelo de Exemplo
                      </Button>
                    </div>
                  </AlertDescription>
                </Alert>
              </div>
            </CardContent>
          </Card>

          {importedData.length > 0 && <ImportSummaryCards summary={summary} />}

          {importedData.length > 0 && summary.duplicates > 0 && (
            <Alert className="border-amber-500 bg-amber-50 dark:bg-amber-950/30" ref={previewSectionRef}>
              <AlertCircle className="h-5 w-5 text-amber-600" />
              <AlertDescription className="text-amber-900 dark:text-amber-200">
                <div className="space-y-2">
                  <p className="font-semibold text-base">
                    Duplicatas Encontradas: {summary.duplicates} lançamentos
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
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <CardTitle>Prévia dos Lançamentos ({filteredData.length} de {importedData.length})</CardTitle>
                  <div className="flex flex-wrap gap-2">
                    {FILTERS.map((f) => (
                      <Button
                        key={f.key}
                        variant={filterType === f.key ? 'default' : 'outline'}
                        size="sm"
                        onClick={() => setFilterType(f.key)}
                      >
                        {f.label(summary, importedData.length)}
                      </Button>
                    ))}
                  </div>
                </div>
              </CardHeader>
              <CardContent className="p-4">
                <div className="max-h-96 overflow-y-auto space-y-3">
                  {filteredData.map((transaction, index) => {
                    const originalIndex = importedData.indexOf(transaction);
                    return (
                      <ImportPreviewItem
                        key={index}
                        row={transaction}
                        isExcluded={excludedIndexes.has(originalIndex)}
                        onToggleExclude={() => handleToggleExclude(originalIndex)}
                        onResolutionChange={(resolution) => handleResolutionChange(originalIndex, resolution)}
                      >
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                          <PreviewField label="Data">
                            {transaction.parsedDate ? transaction.parsedDate.toLocaleDateString('pt-BR') : transaction.data}
                          </PreviewField>
                          <PreviewField label="Valor">{formatCurrency(transaction.valor)}</PreviewField>
                          <PreviewField label="Tipo" className="capitalize">{transaction.tipo}</PreviewField>
                          <PreviewField label="Conta">{transaction.conta}</PreviewField>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs pt-1 border-t">
                          {transaction.categoria && (
                            <PreviewField label="Categoria" strong={false}>
                              {transaction.categoria}
                            </PreviewField>
                          )}
                          {transaction.status && (
                            <PreviewField label="Status" strong={false}>{STATUS_LABEL[transaction.parsedStatus ?? ''] ?? transaction.status}</PreviewField>
                          )}
                          {transaction.parcelas && <PreviewField label="Parcela" strong={false}>{transaction.parcelas}</PreviewField>}
                          {transaction.invoiceMonth && <PreviewField label="Mês Fatura" strong={false}>{transaction.invoiceMonth}</PreviewField>}
                        </div>
                      </ImportPreviewItem>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          )}
        </div>

        <div className="flex justify-end gap-3 pt-4 border-t">
          <Button variant="outline" onClick={handleCancel}>
            Cancelar
          </Button>
          <Button
            onClick={handleImport}
            disabled={transactionsToImportCount === 0 || isProcessing}
          >
            Importar {transactionsToImportCount} lançamento{transactionsToImportCount !== 1 ? 's' : ''}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
