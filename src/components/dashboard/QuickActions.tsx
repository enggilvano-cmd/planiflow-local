import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Plus, ArrowRightLeft, CreditCard } from "lucide-react";
import { useNavigate } from "react-router-dom";

interface QuickActionsProps {
  onAddTransaction: () => void;
  onTransfer: () => void;
}

export const QuickActions = ({ onAddTransaction, onTransfer }: QuickActionsProps) => {
  const navigate = useNavigate();

  return (
    <Card className="p-6">
      <h3 className="text-headline font-semibold mb-4">Ações Rápidas</h3>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Button
          onClick={onAddTransaction}
          className="h-auto flex-col gap-2 py-4"
          variant="outline"
        >
          <Plus className="h-5 w-5" />
          <span className="text-caption">Novo Lançamento</span>
        </Button>
        
        <Button
          onClick={onTransfer}
          className="h-auto flex-col gap-2 py-4"
          variant="outline"
        >
          <ArrowRightLeft className="h-5 w-5" />
          <span className="text-caption">Transferência</span>
        </Button>
        
        <Button
          onClick={() => navigate("/credit-bills")}
          className="h-auto flex-col gap-2 py-4"
          variant="outline"
        >
          <CreditCard className="h-5 w-5" />
          <span className="text-caption">Cartões</span>
        </Button>
      </div>
    </Card>
  );
};
