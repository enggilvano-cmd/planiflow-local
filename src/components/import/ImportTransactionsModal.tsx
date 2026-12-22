import { useState, useMemo, useRef, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Upload, FileSpreadsheet, AlertCircle, MoreVertical, PlusCircle } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { logger } from "@/lib/logger";
import { loadXLSX } from "@/lib/lazyImports";
import { parse, isValid } from "date-fns";
import { ptBR } from "date-fns/locale";
import { createDateFromString, toLocalDateString } from "@/lib/dateUtils";
import type { ImportTransactionData } from '@/types';
import { ImportSummaryCards } from "@/components/import/ImportSummaryCards";
import { Progress } from "@/components/ui/progress";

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

interface ImportedTransaction {
  data: string;
  descricao: string;
  categoria: string;
  tipo: string;
  conta: string;
  contaDestino?: string;
  valor: number;
  status?: string;
  parcelas?: string;
  invoiceMonth?: string;
  isFixed?: boolean;
  isProvision?: boolean;
  isValid: boolean;
  errors: string[];
  accountId?: string;
  toAccountId?: string;
  parsedDate?: Date;
  parsedType?: 'income' | 'expense' | 'transfer';
  parsedStatus?: 'completed' | 'pending';
  isDuplicate: boolean;
  existingTransactionId?: string;
  resolution: 'skip' | 'add' | 'replace';
  id?: string;
  parentTransactionId?: string;
  linkedTransactionId?: string;
  linkedTransactionRef?: string;
}

export function ImportTransactionsModal({ 
  open, 
  onOpenChange, 
  transactions,
  accounts, 
  onImportTransactions 
}: ImportTransactionsModalProps) {
  const [file, setFile] = useState<File | null>(null);
  const [importedData, setImportedData] = useState<ImportedTransaction[]>([]);
  const [excludedIndexes, setExcludedIndexes] = useState<Set<number>>(new Set());
  const [isProcessing, setIsProcessing] = useState(false);
  const [processingProgress, setProcessingProgress] = useState(0);
  const [processingStatus, setProcessingStatus] = useState<string>('');
  const [filterType, setFilterType] = useState<'all' | 'invalid' | 'transfers' | 'valid'>('all');
  const { toast } = useToast();
  const previewSectionRef = useRef<HTMLDivElement>(null);

  // Auto-scroll para preview após processar
  useEffect(() => {
    if (importedData.length > 0 && previewSectionRef.current) {
      setTimeout(() => {
        previewSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 100);
    }
  }, [importedData.length]);

  // Suporte a cabeçalhos exportados em diferentes idiomas
  const HEADERS = {
    date: ['Data', 'Date', 'Fecha', 'Data da Transação'],
    description: ['Descrição', 'Description', 'Descripción', 'Descrição da Transação'],
    category: ['Categoria', 'Category', 'Categoría', 'Categoria da Transação'],
    type: ['Tipo', 'Type', 'Tipo'],
    account: ['Conta', 'Account', 'Cuenta', 'Conta de Origem'],
    toAccount: ['Conta Destino', 'To Account', 'Cuenta Destino', 'Conta de Destino'],
    amount: ['Valor', 'Amount', 'Valor', 'Valor (R$)', 'Value'],
    status: ['Status', 'Status', 'Estado'],
    installments: ['Parcelas', 'Installments', 'Cuotas'],
    invoiceMonth: ['Mês Fatura', 'Invoice Month', 'Mes Factura']
  } as const;

  const pick = (row: Record<string, unknown>, keys: readonly string[]) => {
    if (!row || typeof row !== 'object') {return '';}
    if (!keys || !Array.isArray(keys)) {return '';}
    
    const keyMap = new Map<string, unknown>();
    const rowKeys = Object.keys(row);
    
    for (const k of rowKeys) {
      if (typeof k === 'string') {
        keyMap.set(normalizeKey(k), row[k]);
      }
    }
    
    const keysArray = Array.from(keys);
    
    for (const key of keysArray) {
      if (typeof key === 'string') {
        const candidates = [key, key.toLowerCase()];
        for (const c of candidates) {
          const nk = normalizeKey(c);
          if (keyMap.has(nk)) {
            return keyMap.get(nk);
          }
        }
      }
    }
    return '';
  };

  const normalizeString = (str: string): string => {
    return str
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ');
  };
  const normalizeKey = (str: string): string => normalizeString(str).replace(/[^a-z0-9]/g, '');

  const validateTransactionType = (tipo: string): 'income' | 'expense' | 'transfer' | null => {
    const normalizedType = normalizeString(tipo);
    if (['receita', 'receitas', 'income', 'entrada', 'entradas', 'ingreso', 'ingresos'].includes(normalizedType)) {return 'income';}
    if (['despesa', 'despesas', 'expense', 'expenses', 'saida', 'saidas', 'gasto', 'gastos'].includes(normalizedType)) {return 'expense';}
    if (['transferencia', 'transfer', 'transferir'].includes(normalizedType)) {return 'transfer';}
    return null;
  };

  const validateStatus = (status: string): 'completed' | 'pending' | null => {
    if (!status) {return 'completed';}
    const normalizedStatus = normalizeString(status);
    if (['concluida', 'completed', 'finalizada', 'completada'].includes(normalizedStatus)) {return 'completed';}
    if (['pendente', 'pending', 'em andamento'].includes(normalizedStatus)) {return 'pending';}
    return null;
  };

  const findAccountByName = (accountName: string): Account | null => {
    const normalizedName = accountName.toLowerCase().trim();
    return accounts.find(acc => acc.name.toLowerCase().trim() === normalizedName) || null;
  };

  const parseInvoiceMonth = (value: unknown): string | undefined => {
    if (typeof value === 'string' || typeof value === 'number' || value instanceof Date) {
      try {
        if (!value) {return undefined;}
        
        if (typeof value === 'number') {
          const excelEpoch = new Date(1899, 11, 30);
          const jsDate = new Date(excelEpoch.getTime() + value * 24 * 60 * 60 * 1000);
          if (isValid(jsDate)) {
            const year = jsDate.getFullYear();
            const month = String(jsDate.getMonth() + 1).padStart(2, '0');
            return `${year}-${month}`;
          }
          return undefined;
        }
        
        if (value instanceof Date && isValid(value)) {
          const year = value.getFullYear();
          const month = String(value.getMonth() + 1).padStart(2, '0');
          return `${year}-${month}`;
        }
        
        const str = String(value).trim();
        if (!str) {return undefined;}
        
        if (/^\d{4}-\d{2}$/.test(str)) {
          return str;
        }
        
        if (/^(\d{1,2})[/-](\d{4})$/.test(str)) {
          const match = str.match(/^(\d{1,2})[/-](\d{4})$/);
          if (match) {
            const month = match[1].padStart(2, '0');
            const year = match[2];
            return `${year}-${month}`;
          }
        }
        
        if (/^(\d{4})[/.](\d{1,2})$/.test(str)) {
          const match = str.match(/^(\d{4})[/.](\d{1,2})$/);
          if (match) {
            const year = match[1];
            const month = match[2].padStart(2, '0');
            return `${year}-${month}`;
          }
        }
        
        if (/^\d{1,2}$/.test(str)) {
          const month = str.padStart(2, '0');
          const currentYear = new Date().getFullYear();
          return `${currentYear}-${month}`;
        }
        
        const monthAbbreviations: Record<string, string> = {
          'jan': '01', 'fev': '02', 'mar': '03', 'abr': '04',
          'mai': '05', 'jun': '06', 'jul': '07', 'ago': '08',
          'set': '09', 'out': '10', 'nov': '11', 'dez': '12'
        };
        
        const brazilianMonthMatch = str.toLowerCase().match(/^([a-z]{3})[\/\-]?(\d{2,4})$/);
        if (brazilianMonthMatch) {
          const monthAbbr = brazilianMonthMatch[1];
          let yearStr = brazilianMonthMatch[2];
          
          if (monthAbbreviations[monthAbbr]) {
            if (yearStr.length === 2) {
              const currentCentury = Math.floor(new Date().getFullYear() / 100) * 100;
              const yearNum = parseInt(yearStr, 10);
              yearStr = String(yearNum < 50 ? currentCentury + yearNum : currentCentury - 100 + yearNum);
            }
            return `${yearStr}-${monthAbbreviations[monthAbbr]}`;
          }
        }
        
        try {
          const parsed = parseDate(str);
          if (parsed && isValid(parsed)) {
            const year = parsed.getFullYear();
            const month = String(parsed.getMonth() + 1).padStart(2, '0');
            return `${year}-${month}`;
          }
        } catch (e) {
          // Ignorar erro
        }
        
        return undefined;
      } catch (error) {
        logger.error('[ImportTx] Erro na função parseInvoiceMonth:', {
          value,
          error: error instanceof Error ? error.message : String(error)
        });
        return undefined;
      }
    }
  
    return undefined;
  };

  const parseDate = (dateString: string | number | null | undefined): Date | null => {
    if (typeof dateString === 'number') {
      const excelEpoch = new Date(1899, 11, 30);
      const jsDate = new Date(excelEpoch.getTime() + dateString * 24 * 60 * 60 * 1000);
      return isValid(jsDate) ? jsDate : null;
    }

    if (typeof dateString === 'string') {
      const dateStr = dateString.trim();
      if (!dateStr) {return null;}

      const formats = [
        'dd/MM/yyyy',
        'dd.MM.yyyy',
        'dd/MM/yy',
        'yyyy-MM-dd',
        'MM/dd/yyyy',
        'dd-MM-yyyy',
        'yyyy/MM/dd',
        'd/M/yyyy',
        'd/M/yy'
      ];

      for (const dateFormat of formats) {
        try {
          const parsed = parse(dateStr, dateFormat, new Date(), { locale: ptBR });
          if (isValid(parsed)) {
            return parsed;
          }
        } catch (error) {
          continue;
        }
      }

      const autoDate = new Date(dateStr);
      return isValid(autoDate) ? autoDate : null;
    }

    return null;
  };

  const validateAndCheckDuplicate = (row: Record<string, unknown>): ImportedTransaction => {
    const errors: string[] = [];
    let isValid = true;

    const dataRaw = pick(row, HEADERS.date);
    const data = dataRaw ? String(dataRaw) : '';
    const descricao = String(pick(row, HEADERS.description) || '');
    const categoria = String(pick(row, HEADERS.category) || '');
    const tipo = String(pick(row, HEADERS.type) || '');
    const conta = String(pick(row, HEADERS.account) || '');
    const contaDestino = String(pick(row, HEADERS.toAccount) || '');

    const rawValorOriginal = pick(row, HEADERS.amount);
    let valor: number;

    if (typeof rawValorOriginal === 'number') {
      valor = Math.abs(Math.round(rawValorOriginal * 100));
    } else {
      const rawValor = String(rawValorOriginal || '0').trim();
      const cleanValor = rawValor.replace(/[^0-9,.-]/g, '');
      
      const lastComma = cleanValor.lastIndexOf(',');
      const lastDot = cleanValor.lastIndexOf('.');

      let normalizedValue: string;

      if (lastComma > lastDot) {
        normalizedValue = cleanValor.replace(/\./g, '').replace(',', '.');
      } else if (lastDot > lastComma) {
        normalizedValue = cleanValor.replace(/,/g, '');
      } else if (lastComma === -1 && lastDot === -1) {
        normalizedValue = cleanValor;
      } else {
        if (lastComma !== -1 && lastDot === -1) {
          normalizedValue = cleanValor.replace(',', '.');
        } else {
          normalizedValue = cleanValor;
        }
      }

      const parsed = parseFloat(normalizedValue);
      valor = Math.abs(Math.round(parsed * 100));
    }

    if (!data) {
      errors.push('Data é obrigatória');
      isValid = false;
    }

    if (!descricao) {
      errors.push('Descrição é obrigatória');
      isValid = false;
    }

    if (!categoria) {
      errors.push('Categoria é obrigatória');
      isValid = false;
    }

    if (!tipo) {
      errors.push('Tipo é obrigatório');
      isValid = false;
    }

    if (!conta) {
      errors.push('Conta é obrigatória');
      isValid = false;
    }

    if (isNaN(valor)) {
      errors.push('Valor inválido. Deve ser um número');
      isValid = false;
    } else if (valor <= 0) {
      errors.push('Valor deve ser maior que zero');
      isValid = false;
    }

    const parsedDate = parseDate(dataRaw as string | number | null | undefined);
    if (!parsedDate) {
      errors.push('Formato de data inválido. Use dd/MM/yyyy ou deixe o Excel formatar como data');
      isValid = false;
    }

    const parsedType = validateTransactionType(tipo);
    if (!parsedType) {
      errors.push('Tipo inválido. Use: Receita, Despesa ou Transferência');
      isValid = false;
    }

    const account = findAccountByName(conta);
    const accountId = account?.id;
    if (!account) {
      errors.push('Conta não encontrada. Verifique se a conta existe');
      isValid = false;
    }

    let toAccountId: string | undefined;
    if (parsedType === 'transfer') {
      if (contaDestino) {
        const toAccount = findAccountByName(contaDestino);
        if (toAccount) {
          toAccountId = toAccount.id;
        } else {
          errors.push(`Conta destino '${contaDestino}' não encontrada.`);
          isValid = false;
        }
      }
    }

    const statusStr = String(pick(row, HEADERS.status) || 'completed');
    const parsedStatus = validateStatus(statusStr);
    if (!parsedStatus) {
      errors.push('Status inválido. Use: Concluída ou Pendente');
      isValid = false;
    }

    const invoiceMonthRaw = pick(row, HEADERS.invoiceMonth);
    const invoiceMonth = parseInvoiceMonth(invoiceMonthRaw);

    if (invoiceMonthRaw && !invoiceMonth) {
      errors.push('Aviso: Formato de mês de fatura inválido. Use YYYY-MM ou MM/YYYY. Campo será ignorado.');
    }

    const isFixed = false;
    const isProvision = false;

    const normalizeToUTCDate = (d: Date) => new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0));

    let isDuplicate = false;
    let existingTransactionId: string | undefined;
    if (isValid && parsedDate && accountId) {
      const valorInCents = Math.abs(valor);
      const parsedNorm = normalizeToUTCDate(parsedDate);

      const existingTx = transactions.find(tx => {
        const txDate = createDateFromString(tx.date);
        const isSameDate = 
          txDate.getUTCFullYear() === parsedNorm.getUTCFullYear() &&
          txDate.getUTCMonth() === parsedNorm.getUTCMonth() &&
          txDate.getUTCDate() === parsedNorm.getUTCDate();
        const isSameAmount = Math.abs(tx.amount) === valorInCents;
        const isSameDescription = (tx.description || '').trim().toLowerCase() === String(descricao).trim().toLowerCase();
        const isSameAccount = tx.account_id === accountId;
        
        return isSameAccount && isSameDate && isSameAmount && isSameDescription;
      });

      if (existingTx) {
        isDuplicate = true;
        existingTransactionId = existingTx.id;
      }
    }

    return {
      data,
      descricao,
      categoria,
      tipo,
      conta,
      contaDestino,
      valor: valor,
      status: statusStr,
      parcelas: String(pick(row, HEADERS.installments) || ''),
      invoiceMonth,
      isFixed,
      isProvision,
      isValid,
      errors,
      accountId: accountId,
      toAccountId,
      parsedDate: parsedDate || undefined,
      parsedType: parsedType || undefined,
      parsedStatus: parsedStatus || undefined,
      isDuplicate,
      existingTransactionId,
      resolution: isDuplicate ? 'skip' : 'add',
    };
  };

  const validateHeaders = (headers: string[]): string[] => {
    const requiredHeaders = [
      normalizeKey('Data'),
      normalizeKey('Descrição'),
      normalizeKey('Categoria'),
      normalizeKey('Tipo'),
      normalizeKey('Conta'),
      normalizeKey('Valor')
    ];

    return requiredHeaders.filter(h => !headers.includes(h));
  };

  const processFile = async (file: File) => {
    const XLSX = await loadXLSX();
    const fileBuffer = await file.arrayBuffer();
    const workbook = XLSX.read(fileBuffer, { type: 'array' });

    const sheetName = workbook.SheetNames[0];
    const sheet = workbook.Sheets[sheetName];
    const rawData = XLSX.utils.sheet_to_json(sheet, { defval: '' });

    if (!Array.isArray(rawData) || rawData.length === 0) {
      throw new Error('O arquivo está vazio ou não contém dados válidos.');
    }

    const headers = Object.keys(rawData[0] as object).map(k => normalizeKey(String(k)));
    const missingHeaders = validateHeaders(headers);

    if (missingHeaders.length > 0) {
      throw new Error(`Colunas obrigatórias ausentes: ${missingHeaders.join(', ')}`);
    }

    return rawData;
  };

  // 🔥 OTIMIZAÇÃO: Processar em chunks para evitar travamento
  const processInChunks = async (rawData: unknown[]): Promise<ImportedTransaction[]> => {
    const CHUNK_SIZE = 100; // Processar 100 transações por vez
    const results: ImportedTransaction[] = [];
    const totalChunks = Math.ceil(rawData.length / CHUNK_SIZE);

    for (let i = 0; i < rawData.length; i += CHUNK_SIZE) {
      const chunk = rawData.slice(i, i + CHUNK_SIZE);
      const chunkNumber = Math.floor(i / CHUNK_SIZE) + 1;
      
      setProcessingStatus(`Processando ${i + 1}-${Math.min(i + CHUNK_SIZE, rawData.length)} de ${rawData.length} transações...`);
      setProcessingProgress((chunkNumber / totalChunks) * 100);

      // Processar chunk
      const chunkResults = chunk.map((row: unknown) => 
        validateAndCheckDuplicate(row as Record<string, unknown>)
      );
      
      results.push(...chunkResults);

      // Dar tempo para a UI atualizar (yield to main thread)
      await new Promise(resolve => setTimeout(resolve, 0));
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
      const rawData = await processFile(selectedFile);
      
      logger.info(`[ImportTx] Iniciando processamento de ${rawData.length} transações`);
      
      // 🔥 OTIMIZAÇÃO: Processar em chunks
      const validatedData = await processInChunks(rawData);

      setImportedData(validatedData);

      const summary = validatedData.reduce((acc: { new: number; duplicates: number; invalid: number }, t: ImportedTransaction) => {
        if (!t.isValid) {acc.invalid++;}
        else if (t.isDuplicate) {acc.duplicates++;}
        else {acc.new++;}
        return acc;
      }, { new: 0, duplicates: 0, invalid: 0 });

      const invalidTransactions = validatedData.filter(t => !t.isValid);
      if (invalidTransactions.length > 0) {
        logger.debug(`[ImportTx] ${invalidTransactions.length} transações inválidas encontradas`);
      }

      toast({
        title: 'Arquivo processado',
        description: `Encontradas: ${summary.new} novas, ${summary.duplicates} duplicadas, ${summary.invalid} com erros`,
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
    const transactionsToAdd = importedData
      .filter((t, index) => 
        !excludedIndexes.has(index) && 
        t.isValid && 
        (t.resolution === 'add' || t.resolution === 'replace')
      )
      .map(t => {
        const amountInCents = Math.round(Math.abs(t.valor));
        const amountInReais = amountInCents / 100;
        
        let finalType = t.parsedType as 'income' | 'expense' | 'transfer';
        if (finalType === 'transfer' && !t.toAccountId) {
          finalType = 'income';
        }
        
        return {
          description: t.descricao.trim(),        
          amount: amountInReais,
          category: t.categoria.trim(),
          type: finalType,
          account_id: t.accountId as string,
          to_account_id: t.toAccountId,
          date: (t.parsedDate ? toLocalDateString(t.parsedDate) : undefined) as string,
          status: t.parsedStatus as 'completed' | 'pending',
          installments: t.parcelas && t.parcelas.trim() && t.parcelas.includes('/') ? 
            parseInt(t.parcelas.split('/')[1], 10) || undefined : undefined,
          current_installment: t.parcelas && t.parcelas.trim() && t.parcelas.includes('/') ? 
            parseInt(t.parcelas.split('/')[0], 10) || undefined : undefined,
          invoice_month: t.invoiceMonth && t.invoiceMonth.trim() ? t.invoiceMonth.trim() : undefined,
          is_fixed: undefined,
          is_provision: undefined
        };
      });

    const transactionsToReplaceIds = importedData
      .filter((t, index) => 
        !excludedIndexes.has(index) && 
        t.isValid && 
        t.isDuplicate && 
        t.resolution === 'replace' && 
        t.existingTransactionId
      )
      .map(t => t.existingTransactionId!);

    if (transactionsToAdd.length === 0 && transactionsToReplaceIds.length === 0) {
      toast({
        title: 'Erro',
        description: 'Nenhum item válido para importar',
        variant: "destructive",
      });
      return;
    }

    onImportTransactions(transactionsToAdd, transactionsToReplaceIds);
    
    toast({
      title: 'Sucesso',
      description: `${transactionsToAdd.length} transação(ões) importada(s) com sucesso`,
    });

    setFile(null);
    setImportedData([]);
    setExcludedIndexes(new Set());
    onOpenChange(false);
  };

  const handleCancel = () => {
    setFile(null);
    setImportedData([]);
    setExcludedIndexes(new Set());
    onOpenChange(false);
  };

  const handleToggleExclude = (index: number) => {
    setExcludedIndexes(prev => {
      const newSet = new Set(prev);
      if (newSet.has(index)) {
        newSet.delete(index);
      } else {
        newSet.add(index);
      }
      return newSet;
    });
  };

  const handleResolutionChange = (rowIndex: number, resolution: 'skip' | 'add' | 'replace') => {
    setImportedData(prev => prev.map((row, idx) => 
      idx === rowIndex ? { ...row, resolution } : row
    ));
  };

  // Antes: se carregar a biblioteca de planilhas falhasse (ex.: offline sem o arquivo
  // em cache), o botão não fazia nada e não avisava (Promise sem tratamento).
  const downloadTemplate = async () => {
    try {
      await buildAndDownloadTemplate();
    } catch (error) {
      logger.error("Falha ao gerar o modelo de importação:", error);
      toast({
        title: "Não foi possível baixar o modelo",
        description: navigator.onLine ? "Tente novamente." : "Você está offline. Conecte-se e tente novamente.",
        variant: "destructive",
      });
    }
  };

  const buildAndDownloadTemplate = async () => {
    const XLSX = await loadXLSX();
    
    const checkingAccount = accounts.find(acc => acc.type === 'checking')?.name || 'Conta Corrente';
    const savingsAccount = accounts.find(acc => acc.type === 'savings')?.name || 'Poupança';
    const creditAccount = accounts.find(acc => acc.type === 'credit')?.name || 'Cartão de Crédito';
    
    const templateData = [
      {
        'Data': '15/03/2024',
        'Descrição': 'Salário',
        'Categoria': 'Salário',
        'Tipo': 'Receita',
        'Conta': checkingAccount,
        'Conta Destino': '',
        'Valor': 5000.00,
        'Status': 'Concluída',
        'Parcelas': '',
        'Mês Fatura': ''
      },
      {
        'Data': '16/03/2024',
        'Descrição': 'Supermercado',
        'Categoria': 'Alimentação',
        'Tipo': 'Despesa',
        'Conta': checkingAccount,
        'Conta Destino': '',
        'Valor': 150.50,
        'Status': 'Concluída',
        'Parcelas': '',
        'Mês Fatura': ''
      },
      {
        'Data': '17/03/2024',
        'Descrição': 'Transferência para Poupança',
        'Categoria': 'Transferência',
        'Tipo': 'Transferência',
        'Conta': checkingAccount,
        'Conta Destino': savingsAccount,
        'Valor': 1000.00,
        'Status': 'Concluída',
        'Parcelas': '',
        'Mês Fatura': ''
      },
      {
        'Data': '18/03/2024',
        'Descrição': 'Notebook - Parcela 1',
        'Categoria': 'Eletrônicos',
        'Tipo': 'Despesa',
        'Conta': creditAccount,
        'Conta Destino': '',
        'Valor': 400.00,
        'Status': 'Pendente',
        'Parcelas': '1/3',
        'Mês Fatura': '2024-03'
      },
      {
        'Data': '18/03/2024',
        'Descrição': 'Notebook - Parcela 2',
        'Categoria': 'Eletrônicos',
        'Tipo': 'Despesa',
        'Conta': creditAccount,
        'Conta Destino': '',
        'Valor': 400.00,
        'Status': 'Pendente',
        'Parcelas': '2/3',
        'Mês Fatura': '2024-04'
      },
      {
        'Data': '18/03/2024',
        'Descrição': 'Notebook - Parcela 3',
        'Categoria': 'Eletrônicos',
        'Tipo': 'Despesa',
        'Conta': creditAccount,
        'Conta Destino': '',
        'Valor': 400.00,
        'Status': 'Pendente',
        'Parcelas': '3/3',
        'Mês Fatura': '2024-05'
      }
    ];

    const ws = XLSX.utils.json_to_sheet(templateData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Modelo");

    const colWidths = [
      { wch: 12 },
      { wch: 30 },
      { wch: 20 },
      { wch: 15 },
      { wch: 25 },
      { wch: 25 },
      { wch: 15 },
      { wch: 12 },
      { wch: 12 },
      { wch: 12 }
    ];
    ws['!cols'] = colWidths;

    XLSX.writeFile(wb, 'modelo-importacao-transacoes.xlsx');

    toast({
      title: 'Sucesso',
      description: 'Modelo de exemplo baixado com sucesso',
    });
  };

  const summary = useMemo(() => {
    return importedData.reduce((acc, t, index) => {
      if (excludedIndexes.has(index)) {
        acc.excluded++;
      } else if (!t.isValid) {
        acc.invalid++;
      } else if (t.isDuplicate) {
        acc.duplicates++;
      } else {
        acc.new++;
      }
      return acc;
    }, { new: 0, duplicates: 0, invalid: 0, excluded: 0 });
  }, [importedData, excludedIndexes]);

  const transactionsToImportCount = useMemo(() => {
    return importedData.filter((t, index) => 
      !excludedIndexes.has(index) && 
      t.isValid && 
      (t.resolution === 'add' || t.resolution === 'replace')
    ).length;
  }, [importedData, excludedIndexes]);

  const filteredData = useMemo(() => {
    if (filterType === 'all') {return importedData;}
    if (filterType === 'invalid') {return importedData.filter(t => !t.isValid);}
    if (filterType === 'transfers') {return importedData.filter(t => t.parsedType === 'transfer' || t.tipo?.toLowerCase().includes('transfer'));}
    if (filterType === 'valid') {return importedData.filter(t => t.isValid && !t.isDuplicate);}
    return importedData;
  }, [importedData, filterType]);


  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-hidden flex flex-col" onInteractOutside={(e) => e.preventDefault()} onEscapeKeyDown={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Upload className="h-5 w-5" />
            Importar Transações
          </DialogTitle>
          <DialogDescription>
            Importe transações em lote a partir de um arquivo Excel
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-auto space-y-6">
          {/* File Upload */}
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Selecionar Arquivo</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                <div className="flex items-center gap-4">
                  <Input
                    type="file"
                    accept=".xlsx,.xls"
                    onChange={handleFileSelect}
                    disabled={isProcessing}
                    className="flex-1"
                  />
                  {file && (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <FileSpreadsheet className="h-4 w-4" />
                      {file.name}
                    </div>
                  )}
                </div>

                {/* 🔥 NOVO: Barra de progresso durante processamento */}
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
                        <li><strong>Descrição:</strong> Descrição da transação</li>
                        <li><strong>Categoria:</strong> Categoria da transação</li>
                        <li><strong>Tipo:</strong> Receita, Despesa ou Transferência</li>
                        <li><strong>Conta:</strong> Nome da conta (deve existir no sistema)</li>
                        <li><strong>Valor:</strong> Valor numérico positivo</li>
                        <li><strong>Status:</strong> Concluída ou Pendente (opcional)</li>
                        <li><strong>Parcelas:</strong> Formato 1/3 (opcional)</li>
                      </ul>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => downloadTemplate()}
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

          {/* Summary Stats */}
          {importedData.length > 0 && (
            <ImportSummaryCards summary={summary} />
          )}

          {/* Banner de Ação para Duplicadas */}
          {importedData.length > 0 && summary.duplicates > 0 && (
            <Alert className="border-amber-500 bg-amber-50 dark:bg-amber-950/30" ref={previewSectionRef}>
              <AlertCircle className="h-5 w-5 text-amber-600" />
              <AlertDescription className="text-amber-900 dark:text-amber-200">
                <div className="space-y-2">
                  <p className="font-semibold text-base">
                    Duplicatas Encontradas: {summary.duplicates} transações
                  </p>
                  <p className="text-sm">
                    Para cada item duplicado, escolha uma ação clicando no menu ao lado: <strong>Pular</strong> (ignorar), <strong>Adicionar</strong> (criar novo) ou <strong>Substituir</strong> (sobrescrever existente).
                  </p>
                </div>
              </AlertDescription>
            </Alert>
          )}

          {/* Preview List */}
          {importedData.length > 0 && (
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle>Prévia das Transações ({filteredData.length} de {importedData.length})</CardTitle>
                  <div className="flex gap-2">
                    <Button 
                      variant={filterType === 'all' ? 'default' : 'outline'} 
                      size="sm"
                      onClick={() => setFilterType('all')}
                    >
                      Todas ({importedData.length})
                    </Button>
                    <Button 
                      variant={filterType === 'valid' ? 'default' : 'outline'} 
                      size="sm"
                      onClick={() => setFilterType('valid')}
                    >
                      Válidas ({summary.new})
                    </Button>
                    <Button 
                      variant={filterType === 'invalid' ? 'default' : 'outline'} 
                      size="sm"
                      onClick={() => setFilterType('invalid')}
                    >
                      Com Erros ({summary.invalid})
                    </Button>
                    <Button 
                      variant={filterType === 'transfers' ? 'default' : 'outline'} 
                      size="sm"
                      onClick={() => setFilterType('transfers')}
                    >
                      Transferências
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="p-4">
                <div className="max-h-96 overflow-y-auto space-y-3">
                  {filteredData.map((transaction, index) => {
                    const originalIndex = importedData.indexOf(transaction);
                    const isExcluded = excludedIndexes.has(originalIndex);
                    
                    return (
                      <div 
                        key={index} 
                        className={`border rounded-lg p-3 space-y-2 ${
                          isExcluded ? "opacity-50 bg-muted/50" : "bg-card"
                        }`}
                      >
                        {/* Header: Status + Description + Actions */}
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2 flex-1 min-w-0">
                            {isExcluded ? (
                              <Badge variant="outline" className="bg-muted text-xs shrink-0">Excluída</Badge>
                            ) : !transaction.isValid ? (
                              <Badge variant="destructive" className="text-xs shrink-0">Erro</Badge>
                            ) : transaction.isDuplicate ? (
                              <Badge variant="secondary" className="bg-warning/10 text-warning text-xs shrink-0">Duplicata</Badge>
                            ) : (
                              <Badge variant="default" className="bg-success/10 text-success text-xs shrink-0">Nova</Badge>
                            )}
                            <span className="font-medium text-sm truncate" title={transaction.descricao}>
                              {transaction.descricao}
                            </span>
                          </div>
                          
                          <div className="flex items-center gap-1 shrink-0">
                            <Button
                              variant={isExcluded ? "outline" : "ghost"}
                              size="sm"
                              onClick={() => handleToggleExclude(originalIndex)}
                              className="h-7 px-2"
                              title={isExcluded ? "Incluir" : "Excluir"}
                            >
                              {isExcluded ? <PlusCircle className="h-3.5 w-3.5" /> : "×"}
                            </Button>
                            
                            {!isExcluded && transaction.isDuplicate && transaction.isValid && (
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button variant="outline" size="sm" className="h-7 px-2">
                                    <MoreVertical className="h-3.5 w-3.5" />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="z-50 bg-popover">
                                  <DropdownMenuItem onClick={() => handleResolutionChange(originalIndex, 'skip')}>
                                    Pular (ignorar)
                                  </DropdownMenuItem>
                                  <DropdownMenuItem onClick={() => handleResolutionChange(originalIndex, 'add')}>
                                    Adicionar como nova
                                  </DropdownMenuItem>
                                  <DropdownMenuItem 
                                    onClick={() => handleResolutionChange(originalIndex, 'replace')} 
                                    className="text-destructive"
                                  >
                                    Substituir existente
                                  </DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            )}
                          </div>
                        </div>

                        {/* Details Grid */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                          <div>
                            <span className="text-muted-foreground">Data:</span>
                            <span className="ml-1 font-medium">
                              {transaction.parsedDate 
                                ? transaction.parsedDate.toLocaleDateString('pt-BR')
                                : transaction.data}
                            </span>
                          </div>
                          <div>
                            <span className="text-muted-foreground">Valor:</span>
                            <span className="ml-1 font-medium">R$ {(transaction.valor / 100).toFixed(2)}</span>
                          </div>
                          <div>
                            <span className="text-muted-foreground">Tipo:</span>
                            <span className="ml-1 font-medium capitalize">{transaction.tipo}</span>
                          </div>
                          <div>
                            <span className="text-muted-foreground">Conta:</span>
                            <span className="ml-1 font-medium truncate" title={transaction.conta}>{transaction.conta}</span>
                          </div>
                        </div>

                        {/* Additional Info */}
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs pt-1 border-t">
                          {transaction.categoria && (
                            <div>
                              <span className="text-muted-foreground">Categoria:</span>
                              <span className="ml-1 truncate" title={transaction.categoria}>{transaction.categoria}</span>
                            </div>
                          )}
                          {transaction.status && (
                            <div>
                              <span className="text-muted-foreground">Status:</span>
                              <span className="ml-1 capitalize">{transaction.status}</span>
                            </div>
                          )}
                          {transaction.parcelas && (
                            <div>
                              <span className="text-muted-foreground">Parcela:</span>
                              <span className="ml-1">{transaction.parcelas}</span>
                            </div>
                          )}
                          {transaction.invoiceMonth && (
                            <div>
                              <span className="text-muted-foreground">Mês Fatura:</span>
                              <span className="ml-1">{transaction.invoiceMonth}</span>
                            </div>
                          )}
                        </div>

                        {/* Resolution Badge for Duplicates */}
                        {!isExcluded && transaction.isDuplicate && (
                          <div className="pt-1 border-t">
                            <span className="text-xs text-muted-foreground">Ação: </span>
                            {transaction.resolution === 'skip' && (
                              <Badge variant="outline" className="text-xs">Pular</Badge>
                            )}
                            {transaction.resolution === 'add' && (
                              <Badge variant="default" className="bg-primary/10 text-primary text-xs">Adicionar nova</Badge>
                            )}
                            {transaction.resolution === 'replace' && (
                              <Badge variant="destructive" className="text-xs">Substituir</Badge>
                            )}
                          </div>
                        )}

                        {/* Errors */}
                        {!isExcluded && !transaction.isValid && transaction.errors.length > 0 && (
                          <Alert variant="destructive" className="py-2">
                            <AlertCircle className="h-3 w-3" />
                            <AlertDescription className="text-xs">
                              <div className="space-y-0.5">
                                {transaction.errors.map((error, i) => (
                                  <div key={i}>• {error}</div>
                                ))}
                              </div>
                            </AlertDescription>
                          </Alert>
                        )}
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          )}
        </div>

        {/* Actions */}
        <div className="flex justify-end gap-3 pt-4 border-t">
          <Button variant="outline" onClick={handleCancel}>
            Cancelar
          </Button>
          <Button 
            onClick={handleImport}
            disabled={transactionsToImportCount === 0 || isProcessing}
          >
            Importar {transactionsToImportCount} transação{transactionsToImportCount !== 1 ? 'ões' : ''}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
