import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import type { Category} from "@/types";
import { PREDEFINED_COLORS } from "@/types";
import { ColorPicker } from "@/components/forms/ColorPicker";
import type { AddCategoryModalProps } from "@/types/formProps";
import { useSubmitGuard } from "@/hooks/useSubmitGuard";

export function AddCategoryModal({ open, onOpenChange, onAddCategory }: AddCategoryModalProps) {
  const [formData, setFormData] = useState({
    name: "",
    type: "" as Category["type"] | "",
    color: PREDEFINED_COLORS[0]
  });
  const { isSubmitting, run } = useSubmitGuard();
  const { toast } = useToast();

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    // Trava imediata, liberada sempre — antes um erro de validação retornava sem
    // liberar e o botão ficava preso em "Adicionando..." até recarregar a página
    void run(async () => {
      if (!formData.name.trim() || !formData.type) {
        toast({
          title: "Erro",
          description: "Preencha todos os campos obrigatórios",
          variant: "destructive"
        });
        return;
      }

      try {
        // Aguarda a criação: antes fechava sem esperar e um erro perdia os dados
        await onAddCategory({
          name: formData.name.trim(),
          type: formData.type,
          color: formData.color
        });
      } catch {
        // Quem criou já avisou o motivo; o modal fica aberto com os dados
        return;
      }

      setFormData({
        name: "",
        type: "",
        color: PREDEFINED_COLORS[0]
      });
      onOpenChange(false);
    });
  };

  const handleCancel = () => {
    setFormData({
      name: "",
      type: "",
      color: PREDEFINED_COLORS[0]
    });
    onOpenChange(false);
  };

  const handleColorChange = (color: string) => {
    setFormData(prev => ({ ...prev, color }));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader className="pb-4">
          <DialogTitle className="text-headline">Adicionar Categoria</DialogTitle>
        </DialogHeader>
        
        <form onSubmit={handleSubmit} className="space-y-6">
          <div className="space-y-2">
            <Label htmlFor="name" className="text-caption">Nome da Categoria</Label>
            <Input
              id="name"
              placeholder="Ex: Alimentação, Salário, Lazer..."
              value={formData.name}
              onChange={(e) => setFormData(prev => ({ ...prev, name: e.target.value }))}
              maxLength={50}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="type" className="text-caption">Tipo de Categoria</Label>
            <Select value={formData.type} onValueChange={(value: Category["type"]) => setFormData(prev => ({ ...prev, type: value }))}>
              <SelectTrigger>
                <SelectValue placeholder="Selecione o tipo" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="income">Receita</SelectItem>
                <SelectItem value="expense">Despesa</SelectItem>
                <SelectItem value="both">Ambos</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <ColorPicker
            value={formData.color}
            onChange={handleColorChange}
          />

          <div className="flex gap-3 pt-4">
            <Button type="button" variant="outline" onClick={handleCancel} disabled={isSubmitting} className="flex-1 text-body">
              Cancelar
            </Button>
            <Button type="submit" disabled={isSubmitting} className="flex-1 text-body">
              {isSubmitting ? "Adicionando..." : "Adicionar"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

