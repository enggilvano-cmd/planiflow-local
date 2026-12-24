import { cn } from '@/lib/utils';

/**
 * Símbolo PlaniFlow (manual da marca v1.0): eixo em L, duas barras de meses
 * realizados e a barra do próximo mês sempre à direita.
 *
 * - `onDark`: eixo e barras brancos, barra prevista dourada (sobre azul-noite).
 * - `onLight`: azul-noite com a última barra em azul Plani; no modo escuro
 *   do app vira a versão para fundo escuro automaticamente.
 */
export type BrandSymbolVariant = 'onDark' | 'onLight';

const STROKES: Record<BrandSymbolVariant, { base: string; next: string }> = {
  onDark: { base: 'stroke-white', next: 'stroke-forecast' },
  onLight: { base: 'stroke-brand-night dark:stroke-white', next: 'stroke-primary dark:stroke-forecast' },
};

interface BrandSymbolProps {
  variant?: BrandSymbolVariant;
  className?: string;
  title?: string;
}

export function BrandSymbol({ variant = 'onLight', className, title }: BrandSymbolProps) {
  const s = STROKES[variant];
  return (
    <svg
      viewBox="19.5 18.5 63 63"
      className={cn('shrink-0', className)}
      fill="none"
      strokeWidth={9}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      data-testid="brand-symbol"
    >
      {title && <title>{title}</title>}
      <path d="M24 23V69A8 8 0 0 0 32 77H78" className={s.base} />
      <path d="M41 52V61" className={s.base} />
      <path d="M57.5 28V61" className={s.base} />
      <path d="M74 41V61" className={s.next} />
    </svg>
  );
}

/** Logotipo horizontal: símbolo + nome, com o nome sempre escrito PlaniFlow. */
export function BrandLogo({
  variant = 'onLight',
  className,
  symbolClassName = 'h-7 w-7',
  textClassName = 'text-base',
}: {
  variant?: BrandSymbolVariant;
  className?: string;
  symbolClassName?: string;
  textClassName?: string;
}) {
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <BrandSymbol variant={variant} className={symbolClassName} />
      <span
        className={cn(
          'font-bold tracking-tight',
          variant === 'onDark' ? 'text-white' : 'text-brand-night dark:text-white',
          textClassName,
        )}
      >
        PlaniFlow
      </span>
    </span>
  );
}
