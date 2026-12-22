import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";

export interface LegendItem {
  label: string;
  color: string;
  value: string;
  valueClassName: string;
}

interface ChartLegendListProps {
  items: LegendItem[];
  activeIndex: number | null;
  onActiveChange: (index: number | null) => void;
  /** desktop: ao lado do gráfico, destaca ao passar o mouse; mobile: abaixo, destaca ao tocar */
  mode: "desktop" | "mobile";
  className?: string;
  style?: CSSProperties;
  total?: { value: string; valueClassName: string };
}

/**
 * Legenda clicável dos gráficos de Relatórios: destaca o item ativo e
 * esmaece os demais, em sincronia com as fatias/barras do gráfico.
 */
export function ChartLegendList({
  items,
  activeIndex,
  onActiveChange,
  mode,
  className,
  style,
  total,
}: ChartLegendListProps): JSX.Element {
  const interaction = (index: number) => (mode === "desktop"
    ? { onMouseEnter: () => onActiveChange(index), onMouseLeave: () => onActiveChange(null) }
    : { onClick: () => onActiveChange(activeIndex === index ? null : index) });

  return (
    <div className={className} style={style}>
      {items.map((item, index) => (
        <div
          key={`legend-${mode}-${index}`}
          className={cn(
            "flex items-center justify-between gap-2 text-caption transition-all duration-200 cursor-pointer rounded px-1",
            activeIndex === index ? "bg-muted/50 scale-105 font-medium" : "",
            activeIndex !== null && activeIndex !== index ? "opacity-30" : "opacity-100"
          )}
          {...interaction(index)}
        >
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-3 h-3 rounded-full flex-shrink-0" style={{ backgroundColor: item.color }} />
            <span className="truncate text-foreground">{item.label}</span>
          </div>
          <span className={item.valueClassName}>{item.value}</span>
        </div>
      ))}
      {total && (
        <div className="flex items-center justify-between gap-2 text-caption border-t pt-2 mt-1">
          <span className="font-medium text-foreground pl-5">Total</span>
          <span className={total.valueClassName}>{total.value}</span>
        </div>
      )}
    </div>
  );
}
