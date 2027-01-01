import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

export type FixedScope = "current" | "current-and-remaining" | "all";

interface FixedTransactionScopeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onScopeSelected: (scope: FixedScope) => void;
  mode?: "edit" | "delete";
  hasCompleted?: boolean;
  pendingCount?: number;
}

export function FixedTransactionScopeDialog({
  open,
  onOpenChange,
  onScopeSelected,
  mode = "edit",
  hasCompleted: _hasCompleted = false,
  pendingCount = 0,
}: FixedTransactionScopeDialogProps) {
  const handleScopeSelection = (scope: FixedScope) => {
    onScopeSelected(scope);
    onOpenChange(false);
  };

  const isDelete = mode === "delete";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>
            {isDelete ? "Excluir Lançamento Fixo" : "Editar Lançamento Fixo"}
          </DialogTitle>
          <DialogDescription>
            {isDelete 
              ? "Este é um lançamento recorrente. Escolha como deseja aplicar a exclusão."
              : "Este é um lançamento recorrente. Escolha como deseja aplicar as alterações."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 pt-4">
          <Button 
            variant="outline" 
            className="w-full justify-start h-auto md:h-auto whitespace-normal px-4 py-3 hover:bg-accent hover:text-foreground focus:ring-0 focus:ring-offset-0 focus-visible:ring-0 focus-visible:ring-offset-0"
            onClick={() => handleScopeSelection("current")}
          >
            <div className="text-left">
              <div className="font-medium">Apenas Esta Ocorrência</div>
              <div className="text-sm text-muted-foreground">
                {isDelete 
                  ? "Excluir apenas este lançamento específico deste mês"
                  : "Editar apenas este lançamento específico deste mês"
                }
              </div>
            </div>
          </Button>

          <Button 
            variant="outline" 
            className="w-full justify-start h-auto md:h-auto whitespace-normal px-4 py-3 hover:bg-accent hover:text-foreground focus:ring-0 focus:ring-offset-0 focus-visible:ring-0 focus-visible:ring-offset-0"
            onClick={() => handleScopeSelection("current-and-remaining")}
          >
            <div className="text-left">
              <div className="font-medium">Esta e Próximas Ocorrências</div>
              <div className="text-sm text-muted-foreground">
                {isDelete 
                  ? `Excluir esta e as futuras pendentes (${pendingCount}). A recorrência no Planejamento é mantida`
                  : `Editar esta e as futuras pendentes (${pendingCount}) e o Planejamento. As já pagas não mudam`
                }
              </div>
            </div>
          </Button>

          <Button 
            variant="outline" 
            className="w-full justify-start h-auto md:h-auto whitespace-normal px-4 py-3 hover:bg-accent hover:text-foreground focus:ring-0 focus:ring-offset-0 focus-visible:ring-0 focus-visible:ring-offset-0"
            onClick={() => handleScopeSelection("all")}
          >
            <div className="text-left">
              <div className="font-medium">Todas as Ocorrências</div>
              <div className="text-sm text-muted-foreground">
                {isDelete 
                  ? "Excluir todos os meses pendentes. Os já pagos e a recorrência no Planejamento são mantidos"
                  : "Editar todos os meses pendentes e o Planejamento. Os já pagos não mudam"
                }
              </div>
            </div>
          </Button>
        </div>

        <div className="flex gap-3 pt-4">
          <Button variant="ghost" onClick={() => onOpenChange(false)} className="flex-1">
            Cancelar
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
