import { PieChart } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatCurrency, formatPercentPoints } from "@/lib/formatters";
import type { CategorySlice } from "@/lib/analytics/analyticsData";

interface CategoryReportCardProps {
  /** Título no celular, ex.: "Detalhes - Despesas" */
  shortTitle: string;
  /** Título nas telas maiores, ex.: "Detalhes por Categoria - Despesas" */
  title: string;
  /** valores em REAIS */
  data: CategorySlice[];
  emptyText: string;
}

/** Tabela de valores e percentuais por categoria. */
export function CategoryReportCard({ shortTitle, title, data, emptyText }: CategoryReportCardProps): JSX.Element {
  return (
    <Card className="financial-card mt-6 sm:mt-8">
      <CardHeader className="px-3 pt-3 pb-2 sm:px-4 sm:pt-4">
        <CardTitle className="text-headline">
          <span className="block sm:hidden">{shortTitle}</span>
          <span className="hidden sm:block">{title}</span>
        </CardTitle>
      </CardHeader>
      <CardContent className="p-2 sm:p-3">
        {data.length === 0 ? (
          <div className="text-body text-center py-8 text-muted-foreground">
            <PieChart className="h-12 w-12 mx-auto mb-4 opacity-50" />
            <p className="text-body">{emptyText}</p>
          </div>
        ) : (
          <div className="overflow-x-auto -mx-2 px-2 sm:mx-0 sm:px-0">
            <table className="w-full min-w-max sm:min-w-0">
              <thead>
                <tr className="border-b">
                  <th className="text-left py-2 text-caption">Categoria</th>
                  <th className="text-right py-2 text-caption">Valor</th>
                  <th className="text-right py-2 text-caption hidden sm:table-cell">%</th>
                </tr>
              </thead>
              <tbody>
                {data.map((item) => (
                  <tr key={item.category} className="border-b last:border-b-0">
                    <td className="py-2 sm:py-3">
                      <div className="flex items-center gap-2 sm:gap-3">
                        <div
                          className="w-3 h-3 sm:w-4 sm:h-4 rounded-full flex-shrink-0"
                          style={{ backgroundColor: item.fill }}
                        />
                        <span className="text-body truncate max-w-[120px] sm:max-w-none">{item.category}</span>
                      </div>
                    </td>
                    <td className="text-right py-2 sm:py-3 font-medium text-body">
                      <div className="flex flex-col sm:block">
                        <span>{formatCurrency(item.amount * 100)}</span>
                        <span className="text-caption text-muted-foreground sm:hidden">
                          {formatPercentPoints(item.percentage)}
                        </span>
                      </div>
                    </td>
                    <td className="text-right py-2 sm:py-3 text-body hidden sm:table-cell">
                      {formatPercentPoints(item.percentage)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
