import { useRef, useState } from "react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { CalendarIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/** Largura do calendário (7 dias de 36px + margens) com a folga até a borda da tela. */
const CALENDAR_SPACE = 300;

const CALENDAR_LABELS = {
  labelPrevious: () => "Mês anterior",
  labelNext: () => "Próximo mês",
};

interface DatePickerProps {
  date?: Date;
  onDateChange: (date: Date | undefined) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}

export function DatePicker({
  date,
  onDateChange,
  placeholder = "Selecione uma data",
  className,
  disabled = false,
}: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const [side, setSide] = useState<"right" | "bottom">("right");
  const triggerRef = useRef<HTMLButtonElement>(null);

  // O calendário abre ao lado do campo, com o topo na mesma linha. Em telas
  // estreitas não há espaço em nenhum dos lados, então abre abaixo (ou acima).
  const handleOpenChange = (next: boolean): void => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (next && rect) {
      const roomBeside = Math.max(rect.left, window.innerWidth - rect.right);
      setSide(roomBeside >= CALENDAR_SPACE ? "right" : "bottom");
    }
    setOpen(next);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          variant="outline"
          className={cn(
            "w-full justify-start text-left font-normal",
            !date && "text-muted-foreground",
            className
          )}
          disabled={disabled}
        >
          <CalendarIcon className="mr-2 h-4 w-4" />
          {date ? format(date, "dd/MM/yyyy", { locale: ptBR }) : <span>{placeholder}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" side={side} align="start" collisionPadding={8}>
        <Calendar
          mode="single"
          locale={ptBR}
          labels={CALENDAR_LABELS}
          fixedWeeks
          defaultMonth={date}
          selected={date}
          onSelect={(newDate) => {
            if (newDate) {
              onDateChange(newDate);
              setOpen(false);
            }
          }}
          initialFocus
          className="pointer-events-auto"
        />
      </PopoverContent>
    </Popover>
  );
}
