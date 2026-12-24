import { useState } from "react";
import { PieChart } from "lucide-react";
import { Cell, Pie, PieChart as RechartsPieChart } from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { formatCurrency, formatPercentPoints } from "@/lib/formatters";
import type { CategorySlice } from "@/lib/analytics/analyticsData";
import { ChartLegendList, type LegendItem } from "./ChartLegendList";

interface CategoryPieChartCardProps {
  title: string;
  /** valores em REAIS */
  data: CategorySlice[];
  emptyText: string;
  chartConfig: ChartConfig;
  chartHeight: string;
  isMobile: boolean;
  outerRadius: string | number;
}

const tooltipFormatter = (value: number, name: string) => [formatCurrency(value * 100), ` - ${name}`];
const PERCENT_CLASS = "text-muted-foreground font-medium flex-shrink-0";

/** Pizza de receitas ou despesas por categoria, com legenda de percentuais. */
export function CategoryPieChartCard({
  title,
  data,
  emptyText,
  chartConfig,
  chartHeight,
  isMobile,
  outerRadius,
}: CategoryPieChartCardProps): JSX.Element {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const legendItems: LegendItem[] = data.map((item) => ({
    label: item.category,
    color: item.fill,
    value: formatPercentPoints(item.percentage),
    valueClassName: PERCENT_CLASS,
  }));

  return (
    <Card className="financial-card">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2 px-3 pt-3 sm:px-4 sm:pt-4">
        <CardTitle className="text-headline flex items-center gap-2">
          <PieChart className="h-4 w-4 sm:h-5 sm:w-5" />
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent className="p-2 sm:p-3">
        <div className="relative w-full">
          <ChartContainer config={chartConfig} className={`${chartHeight} w-full overflow-hidden`}>
            <RechartsPieChart width={undefined} height={undefined}>
              <ChartTooltip content={<ChartTooltipContent />} formatter={tooltipFormatter} />
              <Pie
                data={data.map((item) => ({ ...item, name: item.category, value: item.amount }))}
                cx={isMobile ? "50%" : "35%"}
                cy="50%"
                labelLine={false}
                label={false}
                outerRadius={isMobile ? "100%" : outerRadius}
                fill="#8884d8"
                dataKey="value"
              >
                {data.map((entry, index) => (
                  <Cell
                    key={`cell-${index}`}
                    fill={entry.fill}
                    stroke={activeIndex === index ? "hsl(var(--background))" : "none"}
                    strokeWidth={activeIndex === index ? 2 : 0}
                    style={{
                      opacity: activeIndex !== null && activeIndex !== index ? 0.3 : 1,
                      transition: "opacity 0.3s ease",
                      cursor: "pointer",
                    }}
                    onMouseEnter={() => setActiveIndex(index)}
                    onMouseLeave={() => setActiveIndex(null)}
                    onClick={() => setActiveIndex(activeIndex === index ? null : index)}
                  />
                ))}
              </Pie>
            </RechartsPieChart>

            {!isMobile && data.length > 0 && (
              <ChartLegendList
                mode="desktop"
                items={legendItems}
                activeIndex={activeIndex}
                onActiveChange={setActiveIndex}
                className="flex flex-col gap-2 px-4 absolute right-4 top-1/2 -translate-y-1/2"
                style={{ maxWidth: "35%" }}
              />
            )}
          </ChartContainer>
        </div>

        {isMobile && data.length > 0 && (
          <ChartLegendList
            mode="mobile"
            items={legendItems}
            activeIndex={activeIndex}
            onActiveChange={setActiveIndex}
            className="mt-4 flex flex-col gap-2 px-2"
          />
        )}
        {data.length === 0 && (
          <div className="text-body text-center text-muted-foreground py-8">{emptyText}</div>
        )}
      </CardContent>
    </Card>
  );
}
