import { useState } from "react";
import { Download, Upload } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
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
import { useToast } from "@/hooks/use-toast";
import { logger } from "@/lib/logger";
import { BackupFileError, checkBackupFile, hasBackupData, parseBackup, type BackupSummary } from "@/lib/backup/backupFile";
import { collectBackupData, countCurrentTransactions, downloadBackupFile, restoreBackup } from "@/lib/backup/backupService";

type PendingRestore = ReturnType<typeof parseBackup> & { fileName: string; currentTransactions: number | null };

const RELOAD_DELAY_MS = 1500;

/** Lê o arquivo como texto (FileReader: funciona também em navegadores sem Blob.text()). */
const readFileText = (file: File): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result ?? ''));
  reader.onerror = () => reject(reader.error ?? new Error('Erro ao ler o arquivo'));
  reader.readAsText(file);
});

/** Backups gerados antes da correção paravam em 1.000 transações (limite por consulta do servidor). */
export const looksTruncated = (inBackup: number, current: number | null | undefined): boolean =>
  inBackup > 0 && inBackup % 1000 === 0 && typeof current === "number" && current > inBackup;

const describeSummary = (s: BackupSummary): string =>
  `${s.accounts} contas, ${s.categories} categorias e ${s.transactions} lançamentos`;

/**
 * Backup manual: exporta tudo em JSON e restaura um backup.
 *
 * A restauração: valida o arquivo, pede confirmação, baixa um backup dos dados
 * atuais e restaura no servidor numa transação (restore_user_backup). Se algo
 * falhar, nada muda. Antes: começava ao escolher o arquivo, sem confirmação,
 * apagava tudo e só depois tentava inserir, tabela por tabela.
 */
export function ManualBackupCard(): JSX.Element {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<PendingRestore | null>(null);

  const handleExport = async () => {
    try {
      const data = await collectBackupData();
      if (!hasBackupData(data)) {
        toast({ title: 'Nenhum dado para exportar', description: 'Não há dados disponíveis para exportação', variant: "destructive" });
        return;
      }
      const fileName = downloadBackupFile(data);
      toast({ title: 'Backup criado', description: `Backup salvo como ${fileName}` });
    } catch (error) {
      logger.error('Export error:', error);
      toast({ title: 'Erro no backup', description: 'Erro ao criar backup dos dados', variant: "destructive" });
    }
  };

  const handleFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.target;
    const file = input.files?.[0];
    input.value = ''; // permite escolher o mesmo arquivo de novo
    if (!file) {return;}
    try {
      checkBackupFile(file);
      const parsed = parseBackup(await readFileText(file));
      const currentTransactions = await countCurrentTransactions().catch(() => null);
      setPending({ ...parsed, fileName: file.name, currentTransactions });
    } catch (error) {
      const description = error instanceof BackupFileError ? error.message : 'Erro ao ler o arquivo';
      if (!(error instanceof BackupFileError)) {logger.error('Erro ao ler backup:', error);}
      toast({ title: 'Arquivo de backup inválido', description, variant: "destructive" });
    }
  };

  const handleConfirmRestore = async () => {
    if (!pending) {return;}
    const { backup } = pending;
    setPending(null);
    setBusy(true);
    try {
      // Rede de segurança: os dados atuais vão para um arquivo antes de serem substituídos
      const current = await collectBackupData();
      if (hasBackupData(current)) {downloadBackupFile(current, 'planiflow-antes-de-restaurar');}

      const result = await restoreBackup(backup);
      toast({
        title: 'Backup restaurado',
        description: `${describeSummary(result)} restauradas. Recarregando...`,
      });
      setTimeout(() => window.location.reload(), RELOAD_DELAY_MS);
    } catch (error) {
      logger.error('Import error:', error);
      toast({
        title: 'Erro na restauração',
        description: `${error instanceof Error ? error.message : 'Falha desconhecida'}. Nenhum dado foi alterado.`,
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="financial-card">
      <CardHeader>
        <CardTitle className="text-body-large">Backup Manual</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-3">
          <p className="text-body text-muted-foreground">
            Faça backup dos seus dados manualmente a qualquer momento
          </p>
          <div className="grid grid-cols-1 gap-3">
            <Button onClick={handleExport} variant="outline" className="gap-2 justify-start" disabled={busy}>
              <Download className="h-4 w-4" />
              Exportar Backup JSON
            </Button>

            <div className="relative">
              <Button variant="outline" className="gap-2 w-full justify-start" disabled={busy} asChild>
                <label className={`cursor-pointer ${busy ? 'opacity-50' : ''}`}>
                  <Upload className="h-4 w-4" />
                  {busy ? "Restaurando..." : "Importar Dados"}
                  <input
                    type="file"
                    accept=".json,application/json"
                    onChange={handleFileSelected}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                    disabled={busy}
                    aria-label="Selecionar arquivo de backup para importar"
                  />
                </label>
              </Button>
            </div>

            <p className="text-caption text-muted-foreground mt-2">
              Formato JSON completo para backup e restauração de todos os seus dados.
            </p>
          </div>
        </div>
      </CardContent>

      <AlertDialog open={pending !== null} onOpenChange={(open) => { if (!open) {setPending(null);} }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restaurar backup?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>
                  Seus dados atuais (contas, categorias e lançamentos) serão <strong>substituídos</strong> pelos
                  do arquivo <strong>{pending?.fileName}</strong>: {pending ? describeSummary(pending.summary) : ''}.
                </p>
                {typeof pending?.currentTransactions === "number" && (
                  <p>Hoje você tem <strong>{pending.currentTransactions} lançamentos</strong>.</p>
                )}
                {pending && looksTruncated(pending.summary.transactions, pending.currentTransactions) && (
                  <p className="text-destructive font-medium">
                    Atenção: este arquivo tem exatamente {pending.summary.transactions} lançamentos — versões antigas do
                    backup paravam em 1.000. Ele provavelmente está incompleto e restaurá-lo apagaria os demais.
                  </p>
                )}
                <p>Antes, um backup dos seus dados atuais será baixado automaticamente.</p>
                <p>Se algo der errado durante a restauração, nada é alterado.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleConfirmRestore} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              Substituir meus dados
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
