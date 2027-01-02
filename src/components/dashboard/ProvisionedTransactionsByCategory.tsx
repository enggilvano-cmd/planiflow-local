import { useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { TrendingUp, TrendingDown } from 'lucide-react';
import { useSettings } from '@/context/SettingsContext';
import type { Transaction, Category } from '@/types';
import { provisionTotals } from '@/lib/provisions';
import { formatPercentPoints } from '@/lib/formatters';

interface ProvisionedTransactionsByCategoryProps {
  transactions: Transaction[];
  fixedTransactions: Transaction[];
  categories: Category[];
  type: 'income' | 'expense';
  dateFrom?: string;
  dateTo?: string;
}

export function ProvisionedTransactionsByCategory({
  transactions,
  fixedTransactions,
  categories,
  type,
  dateFrom,
  dateTo,
}: ProvisionedTransactionsByCategoryProps) {
  const { formatCurrency } = useSettings();

  const categoryTotals = useMemo(
    () => provisionTotals({ transactions, fixedTransactions, categories, type, dateFrom, dateTo }),
    [transactions, fixedTransactions, categories, type, dateFrom, dateTo]
  );

  const isIncome = type === 'income';
  const title = isIncome ? 'Receitas Previstas' : 'Despesas Previstas';
  const icon = isIncome ? TrendingUp : TrendingDown;
  const Icon = icon;
  const colorClass = isIncome ? 'text-success' : 'text-destructive';
  const bgColorClass = isIncome ? 'bg-success/10' : 'bg-destructive/10';

  // Mesmas cores na legenda e na barra, iguais nos modos claro e escuro
  const completedColor = isIncome ? 'bg-[var(--plan-income)]' : 'bg-[var(--plan-expense)]';
  const pendingColor = isIncome ? 'bg-[var(--plan-income-pending)]' : 'bg-[var(--plan-expense-pending)]';
  const pendingBorder = isIncome ? 'border-[var(--plan-income)]' : 'border-[var(--plan-expense)]';
  const forecastColor = 'bg-[var(--plan-forecast)] border border-[var(--plan-forecast-border)]';

  return (
    <Card className="financial-card h-full">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-medium flex items-center gap-2">
          <div className={`w-8 h-8 rounded-full ${bgColorClass} flex items-center justify-center`}>
            <Icon className={`h-4 w-4 ${colorClass}`} />
          </div>
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {categoryTotals.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-hidden="true">
            <span className="inline-flex items-center gap-1.5">
              <span className={`w-3 h-3 rounded-full ${completedColor}`} />
              Realizado
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className={`w-3 h-3 rounded-full border ${pendingColor} ${pendingBorder}`} />
              Pendente
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className={`w-3 h-3 rounded-full ${forecastColor}`} />
              Previsto
            </span>
          </div>
        )}
        {categoryTotals.length > 0 ? (
          <div className="space-y-3">
            {categoryTotals.map((category) => {
              const share = (value: number) => category.provisioned > 0 ? (value / category.provisioned) * 100 : 0;
              const completedShare = share(category.completed);
              const pendingShare = share(category.pending);
              // Gastar mais que o previsto pede atenção; receber mais é bom e não vira alerta
              const isOverBudget = !isIncome && category.over > 0;
              const completedWidth = Math.min(completedShare, 100);
              const pendingWidth = Math.min(pendingShare, 100 - completedWidth);
              
              return (
                <div 
                  key={category.categoryId} 
                  className={`space-y-1 p-2 rounded-lg transition-all ${isOverBudget ? 'bg-warning/10 border border-warning/30' : ''}`}
                >
                  <div className="flex items-center justify-between text-sm">
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      <div
                        className="w-3 h-3 rounded-full flex-shrink-0"
                        style={{ backgroundColor: category.categoryColor }}
                      />
                      <span className="truncate text-foreground">{category.categoryName}</span>
                    </div>
                    <div className="flex flex-col items-end ml-2">
                      <span className={`font-medium text-xs ${isOverBudget ? 'text-warning' : 'text-foreground'}`}>
                        {formatCurrency(category.completed * 100)}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        de {formatCurrency(category.provisioned * 100)}
                      </span>
                    </div>
                  </div>
                  {/* Fundo dourado com contorno = previsto; cheio = realizado; claro = pendente (manual da marca) */}
                  <div className={`w-full h-2.5 ${forecastColor} rounded-full overflow-hidden flex`}>
                    <div
                      className={`h-full transition-all duration-300 ${pendingWidth > 0 ? 'rounded-l-full' : 'rounded-full'} ${completedColor}`}
                      style={{ width: `${completedWidth}%` }}
                    />
                    <div
                      className={`h-full transition-all duration-300 ${completedWidth > 0 ? 'rounded-r-full' : 'rounded-full'} ${pendingColor}`}
                      style={{ width: `${pendingWidth}%` }}
                    />
                  </div>
                  <div className={`flex flex-wrap justify-end gap-x-3 text-xs ${isOverBudget ? 'text-warning font-medium' : 'text-muted-foreground'}`}>
                    <span>{formatPercentPoints(completedShare)} realizado</span>
                    {category.pending > 0 && <span>{formatCurrency(category.pending * 100)} pendente</span>}
                    {category.over > 0 && (
                      <span className={`font-medium ${isIncome ? 'text-success' : ''}`}>
                        {formatCurrency(category.over * 100)} acima do previsto
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="text-center py-8 text-sm text-muted-foreground">
            Nenhum valor previsto encontrado
          </div>
        )}
      </CardContent>
    </Card>
  );
}
