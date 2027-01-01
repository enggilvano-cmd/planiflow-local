import { useState, useEffect, useMemo } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useCategories } from "@/hooks/useCategories";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { createDateFromString } from "@/lib/dateUtils";
import { dateWithDay } from "@/lib/fixed/fixedView";
import { EditTransactionFormFields } from "@/components/edit-transaction/EditTransactionFormFields";

import type { Transaction, TransactionRecord, Account } from "@/types";

/** day_of_month só vai quando o dia mudou: 31 não cabe na data de um mês curto */
export type FixedSeriesEdit = TransactionRecord & { day_of_month?: number };

interface EditFixedTransactionModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEditTransaction: (transaction: FixedSeriesEdit) => void;
  transaction: Transaction;
  accounts: Account[];
  hideStatusAndInvoice?: boolean;
}

export function EditFixedTransactionModal({
  open,
  onOpenChange,
  onEditTransaction,
  transaction,
  accounts,
  hideStatusAndInvoice = false,
}: EditFixedTransactionModalProps) {
  const [formData, setFormData] = useState({
    description: "",
    amountInCents: 0,
    date: new Date(),
    type: "income" as "income" | "expense",
    category_id: "",
    account_id: "",
    status: "pending" as "pending" | "completed",
    invoiceMonth: "",
  });
  const [dayOfMonth, setDayOfMonth] = useState(1);
  const [isProvision, setIsProvision] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { toast } = useToast();
  const { categories } = useCategories();

  useEffect(() => {
    if (open && transaction) {
      const dateObj = typeof transaction.date === 'string' 
        ? createDateFromString(transaction.date) 
        : transaction.date;

      // transaction.amount vem em REAIS do banco, converter para CENTAVOS
      const amountInReais = Math.abs(Number(transaction.amount));
      const amountInCents = Math.round(amountInReais * 100);

      setDayOfMonth(dateObj.getDate());
      setIsProvision(Boolean(transaction.is_provision));
      setFormData({
        description: transaction.description,
        amountInCents: amountInCents,
        date: dateObj,
        type: transaction.type as "income" | "expense",
        category_id: transaction.category_id || "",
        account_id: transaction.account_id,
        status: "pending", // Fixed transactions don't have status in definition, default to pending
        invoiceMonth: transaction.invoice_month || "",
      });
    }
  }, [open, transaction]);

  const filteredCategories = useMemo(() => {
    if (!formData.type) {return [];}
    const filtered = categories.filter(
      (cat) => cat.type === formData.type || cat.type === "both"
    );
    return filtered;
  }, [categories, formData.type, formData.category_id]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    
    // ⚠️ CRÍTICO: Evitar submissões duplicadas
    if (isSubmitting) {
      return;
    }
    
    setIsSubmitting(true);

    if (!formData.description.trim()) {
      toast({
        title: "Campo obrigatório",
        description: "Por favor, preencha a descrição.",
        variant: "destructive",
      });
      setIsSubmitting(false);
      return;
    }

    if (formData.amountInCents <= 0) {
      toast({
        title: "Valor inválido",
        description: "O valor deve ser maior que zero.",
        variant: "destructive",
      });
      setIsSubmitting(false);
      return;
    }

    if (!formData.account_id) {
      toast({
        title: "Campo obrigatório",
        description: "Por favor, selecione uma conta.",
        variant: "destructive",
      });
      setIsSubmitting(false);
      return;
    }

    // Trocar despesa/receita limpa a categoria: sem escolher outra, a série
    // ficava com uma categoria do tipo errado
    if (!formData.category_id && (formData.type !== transaction.type || isProvision)) {
      toast({
        title: "Campo obrigatório",
        description: isProvision
          ? "Categoria é obrigatória para valores previstos."
          : "Ao trocar o tipo, selecione uma categoria.",
        variant: "destructive",
      });
      setIsSubmitting(false);
      return;
    }

    try {
      // Lógica para preservar mês e ano da transação original, alterando apenas o dia
      const originalDateObj = typeof transaction.date === 'string' 
        ? createDateFromString(transaction.date) 
        : transaction.date;

      const dateString = dateWithDay(originalDateObj, dayOfMonth);
      const dayChanged = dayOfMonth !== originalDateObj.getDate();

      // Ensure amount has correct sign based on type
      // formData.amountInCents está em CENTAVOS, converter para REAIS
      let finalAmountInCents = formData.amountInCents;
      if (formData.type === "expense") {
        finalAmountInCents = -Math.abs(finalAmountInCents);
      } else {
        finalAmountInCents = Math.abs(finalAmountInCents);
      }
      
      // Converter centavos → reais para enviar ao banco
      const finalAmountInReais = finalAmountInCents / 100;

    const transactionUpdate: FixedSeriesEdit = {
      ...transaction, // Keep other fields
      description: formData.description.trim(),
      amount: finalAmountInReais,
      date: dateString,
      type: formData.type,
      category_id: formData.category_id || "",
      account_id: formData.account_id,
      is_fixed: true,
      is_provision: isProvision,
      ...(dayChanged && { day_of_month: dayOfMonth }),
    } as FixedSeriesEdit;

    // Só adiciona invoice_month se tiver valor (não vazio)
    if (formData.invoiceMonth && formData.invoiceMonth.trim() !== '') {
      transactionUpdate.invoice_month = formData.invoiceMonth;
      transactionUpdate.invoice_month_overridden = true;
    } else {
      transactionUpdate.invoice_month = undefined;
      transactionUpdate.invoice_month_overridden = false;
    }
    
      onEditTransaction(transactionUpdate);
    } finally {
      // ⚠️ CRÍTICO: Sempre resetar isSubmitting
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[425px]">
        <DialogHeader className="pb-4">
          <DialogTitle className="text-headline">Editar Lançamento Fixo</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <div className="text-body font-medium">
              Lançamento Fixo
            </div>
          </div>

          <EditTransactionFormFields
            formData={formData}
            onFormDataChange={(updates) => setFormData({ ...formData, ...updates })}
            accounts={accounts}
            filteredCategories={filteredCategories}
            isTransfer={false}
            hideStatusAndInvoice={hideStatusAndInvoice}
            dayOfMonth={dayOfMonth}
            onDayOfMonthChange={setDayOfMonth}
          />

          <div className="flex items-center space-x-2">
            <Switch id="edit_is_provision" checked={isProvision} onCheckedChange={setIsProvision} />
            <Label htmlFor="edit_is_provision">Lançamento com valor previsto</Label>
          </div>

          <div className="flex gap-3 pt-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSubmitting}
              className="flex-1 text-body"
            >
              Cancelar
            </Button>
            <Button type="submit" disabled={isSubmitting} className="flex-1 text-body">
              {isSubmitting ? "Salvando..." : "Salvar Alterações"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
