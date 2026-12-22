import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertCircle, MoreVertical, PlusCircle } from "lucide-react";
import type { DuplicateResolution, ImportedFixedTransaction } from "@/lib/import/fixedImport";

interface FixedImportPreviewItemProps {
  transaction: ImportedFixedTransaction;
  isExcluded: boolean;
  onToggleExclude: () => void;
  onResolutionChange: (resolution: DuplicateResolution) => void;
}

function StatusBadge({ transaction, isExcluded }: { transaction: ImportedFixedTransaction; isExcluded: boolean }): JSX.Element {
  if (isExcluded) {
    return <Badge variant="outline" className="bg-muted text-xs shrink-0">Excluída</Badge>;
  }
  if (!transaction.isValid) {
    return <Badge variant="destructive" className="text-xs shrink-0">Erro</Badge>;
  }
  if (transaction.isDuplicate) {
    return <Badge variant="secondary" className="bg-warning/10 text-warning text-xs shrink-0">Duplicata</Badge>;
  }
  return <Badge variant="default" className="bg-success/10 text-success text-xs shrink-0">Nova</Badge>;
}

const RESOLUTION_BADGE: Record<DuplicateResolution, JSX.Element> = {
  skip: <Badge variant="outline" className="text-xs">Pular</Badge>,
  add: <Badge variant="default" className="bg-primary/10 text-primary text-xs">Adicionar nova</Badge>,
  replace: <Badge variant="destructive" className="text-xs">Substituir</Badge>,
};

function Field({ label, value, title }: { label: string; value: string | number; title?: string }): JSX.Element {
  return (
    <div>
      <span className="text-muted-foreground">{label}:</span>
      <span className="ml-1 font-medium truncate" title={title}>{value}</span>
    </div>
  );
}

/** Cartão de uma linha da planilha na prévia da importação de fixas. */
export function FixedImportPreviewItem({
  transaction,
  isExcluded,
  onToggleExclude,
  onResolutionChange,
}: FixedImportPreviewItemProps): JSX.Element {
  const canResolve = !isExcluded && transaction.isDuplicate && transaction.isValid;

  return (
    <div className={`border rounded-lg p-3 space-y-2 ${isExcluded ? "opacity-50 bg-muted/50" : "bg-card"}`}>
      {/* Status + descrição + ações */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <StatusBadge transaction={transaction} isExcluded={isExcluded} />
          <span className="font-medium text-sm truncate" title={transaction.descricao}>
            {transaction.descricao}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <Button
            variant={isExcluded ? "outline" : "ghost"}
            size="sm"
            onClick={onToggleExclude}
            className="h-7 px-2"
            title={isExcluded ? "Incluir" : "Excluir"}
          >
            {isExcluded ? <PlusCircle className="h-3.5 w-3.5" /> : "×"}
          </Button>

          {canResolve && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="h-7 px-2">
                  <MoreVertical className="h-3.5 w-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="z-50 bg-popover">
                <DropdownMenuItem onClick={() => onResolutionChange('skip')}>Pular (ignorar)</DropdownMenuItem>
                <DropdownMenuItem onClick={() => onResolutionChange('add')}>Adicionar como nova</DropdownMenuItem>
                <DropdownMenuItem onClick={() => onResolutionChange('replace')} className="text-destructive">
                  Substituir existente
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      {/* Detalhes */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
        <Field label="Valor" value={`R$ ${transaction.valor.toFixed(2)}`} />
        <Field label="Dia" value={transaction.diaDoMes} />
        <div>
          <span className="text-muted-foreground">Tipo:</span>
          <span className="ml-1 font-medium capitalize">{transaction.tipo}</span>
        </div>
        <Field label="Conta" value={transaction.conta} title={transaction.conta} />
      </div>

      <div className="grid grid-cols-2 gap-2 text-xs pt-1 border-t">
        {transaction.categoria && (
          <div>
            <span className="text-muted-foreground">Categoria:</span>
            <span className="ml-1 truncate" title={transaction.categoria}>{transaction.categoria}</span>
          </div>
        )}
        <div>
          <span className="text-muted-foreground">Provisão:</span>
          <span className="ml-1">{transaction.isProvision ? 'Sim' : 'Não'}</span>
        </div>
      </div>

      {/* Ação escolhida para duplicatas */}
      {!isExcluded && transaction.isDuplicate && (
        <div className="pt-1 border-t">
          <span className="text-xs text-muted-foreground">Ação: </span>
          {RESOLUTION_BADGE[transaction.resolution]}
        </div>
      )}

      {/* Erros */}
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
}
