import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertCircle, MoreVertical, PlusCircle } from "lucide-react";
import type { DuplicateResolution, ReviewableRow } from "@/lib/import/fixedImport";

export interface PreviewRow extends ReviewableRow {
  descricao: string;
  errors: string[];
}

interface ImportPreviewItemProps {
  row: PreviewRow;
  isExcluded: boolean;
  onToggleExclude: () => void;
  onResolutionChange: (resolution: DuplicateResolution) => void;
  /** Campos específicos de cada importação (valor, data, conta…). */
  children: ReactNode;
}

function StatusBadge({ row, isExcluded }: { row: PreviewRow; isExcluded: boolean }): JSX.Element {
  if (isExcluded) {
    return <Badge variant="outline" className="bg-muted text-xs shrink-0">Excluída</Badge>;
  }
  if (!row.isValid) {
    return <Badge variant="destructive" className="text-xs shrink-0">Erro</Badge>;
  }
  if (row.isDuplicate) {
    return <Badge variant="secondary" className="bg-warning/10 text-warning text-xs shrink-0">Duplicata</Badge>;
  }
  return <Badge variant="default" className="bg-success/10 text-success text-xs shrink-0">Nova</Badge>;
}

const RESOLUTION_BADGE: Record<DuplicateResolution, JSX.Element> = {
  skip: <Badge variant="outline" className="text-xs">Pular</Badge>,
  add: <Badge variant="default" className="bg-primary/10 text-primary text-xs">Adicionar nova</Badge>,
  replace: <Badge variant="destructive" className="text-xs">Substituir</Badge>,
};

/** Campo "Rótulo: valor" dos cartões da prévia. */
export function PreviewField({ label, children, title, strong = true, className = "" }: {
  label: string;
  children: ReactNode;
  title?: string;
  strong?: boolean;
  className?: string;
}): JSX.Element {
  return (
    <div className="min-w-0 break-words">
      <span className="text-muted-foreground">{label}:</span>
      <span className={`ml-1 inline-block max-w-full ${strong ? "font-medium " : ""}${className}`} title={title}>{children}</span>
    </div>
  );
}

/**
 * Cartão de uma linha na prévia de importação: situação (nova/duplicata/erro/
 * excluída), excluir/incluir, ação para duplicatas e lista de erros.
 */
export function ImportPreviewItem({
  row,
  isExcluded,
  onToggleExclude,
  onResolutionChange,
  children,
}: ImportPreviewItemProps): JSX.Element {
  const canResolve = !isExcluded && row.isDuplicate && row.isValid;

  return (
    <div className={`border rounded-lg p-3 space-y-2 ${isExcluded ? "opacity-50 bg-muted/50" : "bg-card"}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
          <StatusBadge row={row} isExcluded={isExcluded} />
          <span className="min-w-0 flex-1 basis-40 break-words font-medium text-sm">
            {row.descricao}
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

      {children}

      {!isExcluded && row.isDuplicate && (
        <div className="pt-1 border-t">
          <span className="text-xs text-muted-foreground">Ação: </span>
          {RESOLUTION_BADGE[row.resolution]}
        </div>
      )}

      {!isExcluded && !row.isValid && row.errors.length > 0 && (
        <Alert variant="destructive" className="py-2">
          <AlertCircle className="h-3 w-3" />
          <AlertDescription className="text-xs">
            <div className="space-y-0.5">
              {row.errors.map((error, i) => (
                <div key={i}>• {error}</div>
              ))}
            </div>
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}
