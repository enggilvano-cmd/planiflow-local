import { Card, CardContent } from '@/components/ui/card';
import { DollarSign, TrendingUp, TrendingDown, CreditCard, Clock, Wallet } from 'lucide-react';
import type { NavigationParams, AccountFilterType, TransactionFilterType, StatusFilterType, DateFilterType } from '@/types';
import { logger } from '@/lib/logger';
import { creditUsage } from '@/lib/creditUsage';

/** Limite utilizado: cor normal; atenção a partir de 80%; despesa/erro acima do limite. Sempre com palavra. */
const USAGE_STYLE = {
  ok: { value: 'text-foreground', bubble: 'bg-muted', icon: 'text-muted-foreground', note: 'Cartões de Crédito', noteClass: 'text-muted-foreground opacity-70' },
  near: { value: 'text-warning', bubble: 'bg-warning/10', icon: 'text-warning', note: 'Perto do limite', noteClass: 'text-warning font-medium' },
  over: { value: 'text-destructive', bubble: 'bg-destructive/10', icon: 'text-destructive', note: 'Acima do limite', noteClass: 'text-destructive font-medium' },
} as const;

interface BalanceCardsProps {
  formatCurrency: (value: number) => string;
  totalBalance: number;
  periodIncome: number;
  periodExpenses: number;
  creditAvailable: number;
  creditLimitUsed: number;
  creditCardExpenses: number;
  pendingIncome: number;
  pendingExpenses: number;
  pendingIncomeCount: number;
  pendingExpensesCount: number;
  getPeriodLabel: () => string;
  getNavigationParams: () => NavigationParams;
  onNavigateToAccounts?: (filterType?: 'credit') => void;
  onNavigateToTransactions?: (
    filterType?: TransactionFilterType,
    filterStatus?: StatusFilterType,
    dateFilter?: DateFilterType,
    filterAccountType?: AccountFilterType,
    selectedMonth?: Date,
    customStartDate?: Date,
    customEndDate?: Date
  ) => void;
  isFetching?: boolean; // ✅ NOVO: Indicador de loading
}

export function BalanceCards({
  formatCurrency,
  totalBalance,
  periodIncome,
  periodExpenses,
  creditAvailable,
  creditLimitUsed,
  creditCardExpenses,
  pendingIncome,
  pendingExpenses,
  pendingIncomeCount,
  pendingExpensesCount,
  getPeriodLabel,
  getNavigationParams,
  onNavigateToAccounts,
  onNavigateToTransactions,
  isFetching = false, // ✅ NOVO: Default false para não quebrar código existente
}: BalanceCardsProps) {
  logger.debug('BalanceCards rendered with values:', {
    totalBalance,
    periodIncome,
    periodExpenses,
    creditAvailable,
    creditLimitUsed,
    creditCardExpenses,
    pendingIncome,
    pendingExpenses,
    isFetching,
  });
  const usage = USAGE_STYLE[creditUsage(creditLimitUsed, creditAvailable).level];

  return (
    <>
      <Card
        className={`financial-card cursor-pointer apple-interaction hover:scale-[1.02] transition-transform col-span-2 sm:col-span-1 ${isFetching ? 'opacity-60 pointer-events-none' : ''}`}
        onClick={() => onNavigateToAccounts?.()}
        role="button"
        tabIndex={0}
        aria-label={`Saldo Total: ${formatCurrency(totalBalance)}. Clique para ver contas`}
      >
        <CardContent className="p-3 text-center relative">
          <div className="flex items-center justify-center gap-2 mb-1">
            <div className="w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center">
              <DollarSign className={`h-3.5 w-3.5 text-primary ${isFetching ? 'animate-pulse' : ''}`} />
            </div>
          </div>
          {isFetching && (
            <div className="absolute top-2 right-2">
              <div className="w-2 h-2 bg-primary rounded-full animate-pulse" />
            </div>
          )}
          {/* 13 px só abaixo de 390 px, para o título caber em uma linha */}
          <p className="text-[13px] leading-5 font-medium min-[390px]:text-caption text-muted-foreground mb-1">
            Saldo Total Atual
          </p>
          <div
            className={`balance-text ${
              totalBalance >= 0 ? 'balance-positive' : 'balance-negative'
            }`}
          >
            {formatCurrency(totalBalance)}
          </div>
          <p className="text-caption text-muted-foreground mt-1 opacity-70" title="O saldo mostrado é sempre o valor atual de todas as suas contas, independente dos filtros de data aplicados">
            Saldo de hoje, em todas as contas
          </p>
        </CardContent>
      </Card>

      <Card
        className="financial-card cursor-pointer apple-interaction hover:scale-[1.02] transition-transform"
        onClick={() => {
          const params = getNavigationParams();
          onNavigateToTransactions?.(
            'income',
            'all',
            params.dateFilter,
            'all',
            params.selectedMonth,
            params.customStartDate,
            params.customEndDate
          );
        }}
        role="button"
        tabIndex={0}
        aria-label={`Receitas do Mês: ${formatCurrency(periodIncome)}. Clique para ver todas as receitas`}
      >
        <CardContent className="px-0 py-3 sm:p-3 text-center">
          <div className="flex items-center justify-center gap-2 mb-1">
            <div className="w-7 h-7 rounded-full bg-success/10 flex items-center justify-center">
              <TrendingUp className="h-3.5 w-3.5 text-success" />
            </div>
          </div>
          {/* 13 px só abaixo de 390 px, para o título caber em uma linha */}
          <p className="text-[13px] leading-5 font-medium min-[390px]:text-caption text-muted-foreground mb-1">
            Receitas
          </p>
          <div className="balance-text balance-positive">
            {formatCurrency(periodIncome)}
          </div>
          <p className="text-caption text-muted-foreground mt-1 opacity-70">
            {getPeriodLabel()}
          </p>
        </CardContent>
      </Card>

      <Card
        className="financial-card cursor-pointer apple-interaction hover:scale-[1.02] transition-transform"
        onClick={() => {
          const params = getNavigationParams();
          onNavigateToTransactions?.(
            'expense',
            'all',
            params.dateFilter,
            'all',
            params.selectedMonth,
            params.customStartDate,
            params.customEndDate
          );
        }}
        role="button"
        tabIndex={0}
        aria-label={`Despesas do Mês: ${formatCurrency(periodExpenses)}. Clique para ver todas as despesas`}
      >
        <CardContent className="px-0 py-3 sm:p-3 text-center">
          <div className="flex items-center justify-center gap-2 mb-1">
            <div className="w-7 h-7 rounded-full bg-destructive/10 flex items-center justify-center">
              <TrendingDown className="h-3.5 w-3.5 text-destructive" />
            </div>
          </div>
          {/* 13 px só abaixo de 390 px, para o título caber em uma linha */}
          <p className="text-[13px] leading-5 font-medium min-[390px]:text-caption text-muted-foreground mb-1">
            Despesas
          </p>
          <div className="balance-text balance-negative">
            {formatCurrency(periodExpenses)}
          </div>
          <p className="text-caption text-muted-foreground mt-1 opacity-70">
            {getPeriodLabel()}
          </p>
        </CardContent>
      </Card>

      <Card
        className="financial-card cursor-pointer apple-interaction hover:scale-[1.02] transition-transform"
        onClick={() => onNavigateToAccounts?.('credit')}
        role="button"
        tabIndex={0}
        aria-label={`Crédito Disponível: ${formatCurrency(creditAvailable)}. Clique para ver cartões`}
      >
        <CardContent className="px-0 py-3 sm:p-3 text-center">
          <div className="flex items-center justify-center gap-2 mb-1">
            <div className="w-7 h-7 rounded-full bg-muted flex items-center justify-center">
              <Wallet className="h-3.5 w-3.5 text-muted-foreground" />
            </div>
          </div>
          {/* 13 px só abaixo de 390 px, para o título caber em uma linha */}
          <p className="text-[13px] leading-5 font-medium min-[390px]:text-caption text-muted-foreground mb-1">
            Crédito Disponível
          </p>
          <div className={`balance-text ${creditAvailable < 0 ? 'text-destructive' : 'text-foreground'}`}>
            {formatCurrency(creditAvailable)}
          </div>
          <p className="text-caption text-muted-foreground mt-1 opacity-70">
            Limite do Cartão
          </p>
        </CardContent>
      </Card>

      <Card
        className="financial-card cursor-pointer apple-interaction hover:scale-[1.02] transition-transform"
        onClick={() => onNavigateToAccounts?.('credit')}
        role="button"
        tabIndex={0}
        aria-label={`Limite Utilizado: ${formatCurrency(creditLimitUsed)}${usage.note !== 'Cartões de Crédito' ? `, ${usage.note.toLowerCase()}` : ''}. Clique para ver cartões`}
      >
        <CardContent className="px-0 py-3 sm:p-3 text-center">
          <div className="flex items-center justify-center gap-2 mb-1">
            <div className={`w-7 h-7 rounded-full ${usage.bubble} flex items-center justify-center`}>
              <CreditCard className={`h-3.5 w-3.5 ${usage.icon}`} />
            </div>
          </div>
          {/* 13 px só abaixo de 390 px, para o título caber em uma linha */}
          <p className="text-[13px] leading-5 font-medium min-[390px]:text-caption text-muted-foreground mb-1">
            Limite Utilizado
          </p>
          <div className={`balance-text ${usage.value}`}>
            {formatCurrency(creditLimitUsed)}
          </div>
          <p className={`text-caption mt-1 ${usage.noteClass}`}>
            {usage.note}
          </p>
        </CardContent>
      </Card>

      <Card
        className="financial-card cursor-pointer apple-interaction hover:scale-[1.02] transition-transform"
        onClick={() => {
          const params = getNavigationParams();
          onNavigateToTransactions?.(
            'income',
            'pending',
            params.dateFilter,
            'all',
            params.selectedMonth,
            params.customStartDate,
            params.customEndDate
          );
        }}
        role="button"
        tabIndex={0}
        aria-label={`Receitas Pendentes: ${formatCurrency(pendingIncome)}. Clique para ver detalhes`}
      >
        <CardContent className="px-0 py-3 sm:p-3 text-center">
          <div className="flex items-center justify-center gap-2 mb-1">
            <div className="w-7 h-7 rounded-full bg-success/10 flex items-center justify-center">
              <Clock className="h-3.5 w-3.5 text-success" />
            </div>
            {pendingIncomeCount > 0 && (
              <div className="flex items-center justify-center min-w-[30px] h-[30px] px-2 rounded-full bg-forecast text-forecast-foreground">
                <span className="text-base font-bold">{pendingIncomeCount}</span>
              </div>
            )}
          </div>
          {/* 13 px só abaixo de 390 px, para o título caber em uma linha */}
          <p className="text-[13px] leading-5 font-medium min-[390px]:text-caption text-muted-foreground mb-1">
            Receitas Pendentes
          </p>
          <div className="balance-text text-success">
            {formatCurrency(pendingIncome)}
          </div>
          <p className="text-caption text-muted-foreground mt-1 opacity-70">
            {getPeriodLabel()}
          </p>
        </CardContent>
      </Card>

      <Card
        className="financial-card cursor-pointer apple-interaction hover:scale-[1.02] transition-transform"
        onClick={() => {
          const params = getNavigationParams();
          onNavigateToTransactions?.(
            'expense',
            'pending',
            params.dateFilter,
            'all',
            params.selectedMonth,
            params.customStartDate,
            params.customEndDate
          );
        }}
        role="button"
        tabIndex={0}
        aria-label={`Despesas Pendentes: ${formatCurrency(pendingExpenses)}. Clique para ver detalhes`}
      >
        <CardContent className="px-0 py-3 sm:p-3 text-center">
          <div className="flex items-center justify-center gap-2 mb-1">
            <div className="w-7 h-7 rounded-full bg-destructive/10 flex items-center justify-center">
              <Clock className="h-3.5 w-3.5 text-destructive" />
            </div>
            {pendingExpensesCount > 0 && (
              <div className="flex items-center justify-center min-w-[30px] h-[30px] px-2 rounded-full bg-forecast text-forecast-foreground">
                <span className="text-base font-bold">{pendingExpensesCount}</span>
              </div>
            )}
          </div>
          {/* 13 px só abaixo de 390 px, para o título caber em uma linha */}
          <p className="text-[13px] leading-5 font-medium min-[390px]:text-caption text-muted-foreground mb-1">
            Despesas Pendentes
          </p>
          <div className="balance-text text-destructive">
            {formatCurrency(pendingExpenses)}
          </div>
          <p className="text-caption text-muted-foreground mt-1 opacity-70">
            {getPeriodLabel()}
          </p>
        </CardContent>
      </Card>
    </>
  );
}
