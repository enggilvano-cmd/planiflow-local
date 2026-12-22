import { useMemo, useState } from "react";
import { BarChart3 } from "lucide-react";
import { Bar, BarChart, Cell, ReferenceLine, ResponsiveContainer, XAxis, YAxis } from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { formatCurrency } from "@/lib/formatters";
import { formatCurrencyForAxis } from "@/lib/chartUtils";
import { chartConfigOf, type AccountBar } from "@/lib/analytics/analyticsData";
import { ChartLegendList, type LegendItem } from "./ChartLegendList";

interface AccountBarChartCardProps {
  title: string;
  /** valores em REAIS */
  data: AccountBar[];
  /**
   * balance: barras positivas/negativas, valor colorido pelo sinal;
   * used: uma barra na cor da conta, valor sempre em vermelho (limite usado).
   */
  variant: "balance" | "used";
  /** Texto depois do valor no tooltip, ex.: " - Saldo" */
  tooltipLabel: string;
  chartHeight: string;
  isMobile: boolean;
}

const toBRL = (reais: number): string => formatCurrency(reais * 100);
const signClass = (n: number): string => `font-medium flex-shrink-0 ${n >= 0 ? "text-success" : "text-destructive"}`;
const USED_CLASS = "font-medium flex-shrink-0 text-destructive";

/** Cartão com gráfico de barras por conta (saldos, crédito disponível, limite usado). */
export function AccountBarChartCard({
  title,
  data,
  variant,
  tooltipLabel,
  chartHeight,
  isMobile,
}: AccountBarChartCardProps): JSX.Element {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const config = useMemo(() => chartConfigOf(data), [data]);
  const total = data.reduce((sum, d) => sum + d.balance, 0);

  const legendItems: LegendItem[] = data.map((d) => ({
    label: d.name,
    color: d.color,
    value: toBRL(d.balance),
    valueClassName: variant === "used" ? USED_CLASS : signClass(d.balance),
  }));
  const legendTotal = { value: toBRL(total), valueClassName: variant === "used" ? USED_CLASS : signClass(total) };

  // Mostra o saldo real, não os valores divididos em positivo/negativo
  const tooltipFormatter = (value: number, _name: string, props: { payload?: { balance?: number } }) =>
    [toBRL(props?.payload?.balance ?? value), tooltipLabel];

  const cellProps = (index: number) => ({
    style: {
      opacity: activeIndex !== null && activeIndex !== index ? 0.3 : 1,
      transition: "opacity 0.3s ease",
      cursor: "pointer",
    },
    onMouseEnter: () => setActiveIndex(index),
    onMouseLeave: () => setActiveIndex(null),
    onClick: () => setActiveIndex(activeIndex === index ? null : index),
  });

  return (
    <Card className="financial-card">
      <CardHeader className="px-3 pt-3 pb-2 sm:px-4 sm:pt-4">
        <CardTitle className="text-headline flex items-center gap-2">
          <BarChart3 className="h-4 w-4 sm:h-5 sm:w-5" />
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent className="p-2 sm:p-3">
        <div className="relative w-full">
          <ChartContainer config={config} className={`${chartHeight} w-full overflow-hidden`}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={data}
                margin={{ top: 20, right: isMobile ? 15 : 240, bottom: isMobile ? 0 : 30, left: isMobile ? 0 : 20 }}
              >
                <XAxis dataKey="name" tick={false} axisLine={false} height={0} />
                <YAxis
                  tickFormatter={(value) => formatCurrencyForAxis(value, isMobile)}
                  tick={{ fontSize: isMobile ? 9 : 11 }}
                  width={isMobile ? 35 : 60}
                />
                <ReferenceLine y={0} stroke="hsl(var(--foreground))" strokeOpacity={0.5} />
                <ChartTooltip content={<ChartTooltipContent />} formatter={tooltipFormatter} />
                {variant === "used" ? (
                  <Bar dataKey="positiveBalance" stackId="balance" fill="hsl(var(--destructive))">
                    {data.map((entry, index) => (
                      <Cell key={`cell-used-${index}`} fill={entry.color} {...cellProps(index)} />
                    ))}
                  </Bar>
                ) : (
                  [
                    <Bar key="pos" dataKey="positiveBalance" stackId="balance" fill="hsl(var(--success))">
                      {data.map((entry, index) => (
                        <Cell key={`cell-pos-${index}`} fill={entry.balance > 0 ? entry.color : "transparent"} {...cellProps(index)} />
                      ))}
                    </Bar>,
                    <Bar key="neg" dataKey="negativeBalance" stackId="balance" fill="hsl(var(--destructive))">
                      {data.map((entry, index) => (
                        <Cell key={`cell-neg-${index}`} fill={entry.balance < 0 ? entry.color : "transparent"} {...cellProps(index)} />
                      ))}
                    </Bar>,
                  ]
                )}
              </BarChart>
            </ResponsiveContainer>
          </ChartContainer>

          {!isMobile && data.length > 0 && (
            <ChartLegendList
              mode="desktop"
              items={legendItems}
              total={legendTotal}
              activeIndex={activeIndex}
              onActiveChange={setActiveIndex}
              className="flex flex-col gap-2 px-4 absolute right-2 top-1/2 -translate-y-1/2 z-10"
              style={{ maxWidth: "38%" }}
            />
          )}
        </div>

        {isMobile && data.length > 0 && (
          <ChartLegendList
            mode="mobile"
            items={legendItems}
            total={legendTotal}
            activeIndex={activeIndex}
            onActiveChange={setActiveIndex}
            className="mt-4 flex flex-col gap-2 px-2"
          />
        )}
      </CardContent>
    </Card>
  );
}
