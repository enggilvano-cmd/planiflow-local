import type { JSX } from "react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

interface DayOfMonthSelectProps {
  value: number;
  onChange: (day: number) => void;
}

const DAYS = Array.from({ length: 31 }, (_, i) => i + 1);

/** Dia do vencimento de um lançamento fixo (criar e editar no Planejamento). */
export function DayOfMonthSelect({ value, onChange }: DayOfMonthSelectProps): JSX.Element {
  return (
    <div className="space-y-2">
      <Label htmlFor="day_of_month" className="text-caption">Dia do vencimento</Label>
      <Select value={String(value)} onValueChange={(v) => onChange(Number(v))}>
        <SelectTrigger id="day_of_month">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {DAYS.map((day) => (
            <SelectItem key={day} value={String(day)}>Dia {day}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      {value > 28 && (
        <p className="text-caption text-muted-foreground">
          Nos meses mais curtos, vale o último dia do mês.
        </p>
      )}
    </div>
  );
}
