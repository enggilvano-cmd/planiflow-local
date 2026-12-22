import * as React from "react"
import * as RechartsPrimitive from "recharts"

import { cn } from "@/lib/utils"
import { logger } from "@/lib/logger"

// Format: { THEME_NAME: CSS_SELECTOR }
const THEMES = { light: "", dark: ".dark" } as const

export type ChartConfig = {
  [k in string]: {
    label?: React.ReactNode
    icon?: React.ComponentType
  } & (
    | { color?: string; theme?: never }
    | { color?: never; theme: Record<keyof typeof THEMES, string> }
  )
}

type ChartContextProps = {
  config: ChartConfig
}

const ChartContext = React.createContext<ChartContextProps | null>(null)

function useChart() {
  const context = React.useContext(ChartContext)

  if (!context) {
    throw new Error("useChart must be used within a <ChartContainer />")
  }

  return context
}

const ChartContainer = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div"> & {
    config: ChartConfig
    children: React.ComponentProps<
      typeof RechartsPrimitive.ResponsiveContainer
    >["children"]
  }
>(({ id, className, children, config, ...props }, ref) => {
  const uniqueId = React.useId()
  const chartId = `chart-${id || uniqueId.replace(/:/g, "")}`

  return (
    <ChartContext.Provider value={{ config }}>
      <div
        data-chart={chartId}
        ref={ref}
        className={cn(
          "flex aspect-video justify-center text-xs [&_.recharts-cartesian-axis-tick_text]:fill-muted-foreground [&_.recharts-cartesian-grid_line[stroke='#ccc']]:stroke-border/50 [&_.recharts-curve.recharts-tooltip-cursor]:stroke-border [&_.recharts-dot[stroke='#fff']]:stroke-transparent [&_.recharts-layer]:outline-none [&_.recharts-polar-grid_[stroke='#ccc']]:stroke-border [&_.recharts-radial-bar-background-sector]:fill-muted [&_.recharts-rectangle.recharts-tooltip-cursor]:fill-muted [&_.recharts-reference-line_[stroke='#ccc']]:stroke-border [&_.recharts-sector[stroke='#fff']]:stroke-transparent [&_.recharts-sector]:outline-none [&_.recharts-surface]:outline-none",
          className
        )}
        {...props}
      >
        <ChartStyle id={chartId} config={config} />
        <RechartsPrimitive.ResponsiveContainer>
          {children}
        </RechartsPrimitive.ResponsiveContainer>
      </div>
    </ChartContext.Provider>
  )
})
ChartContainer.displayName = "Chart"

/**
 * Sanitiza valores de cor para prevenir CSS injection
 * Aceita: hex, rgb, hsl, named colors, CSS variables
 */
const sanitizeColorValue = (value: string): string => {
  if (!value || typeof value !== 'string') {return '';}
  
  // Remove whitespace
  const trimmed = value.trim();
  
  // Validar padrões seguros: hex, rgb, hsl, named colors, ou CSS variables
  const safePatterns = [
    /^#[0-9A-Fa-f]{3,8}$/, // hex colors
    /^rgb\([0-9]{1,3},\s*[0-9]{1,3},\s*[0-9]{1,3}\)$/, // rgb
    /^rgba\([0-9]{1,3},\s*[0-9]{1,3},\s*[0-9]{1,3},\s*[0-9.]+\)$/, // rgba
    /^hsl\([0-9]{1,3},\s*[0-9]{1,3}%,\s*[0-9]{1,3}%\)$/, // hsl normal
    /^hsl\(var\(--[a-zA-Z0-9_-]+\)\)$/, // hsl com CSS variable: hsl(var(--color))
    /^var\(--[a-zA-Z0-9_-]+\)$/, // CSS variables
    /^[a-z]+$/ // named colors (red, blue, etc)
  ];
  
  const isValid = safePatterns.some(pattern => pattern.test(trimmed));
  
  if (!isValid) {
    // Suprimir warning para padrões do shadcn/ui
    if (!trimmed.includes('var(--')) {
      logger.warn('[Chart] Invalid color value detected:', value);
    }
    return '';
  }
  
  return trimmed;
};

const ChartStyle = ({ id, config }: { id: string; config: ChartConfig }) => {
  // ✅ SEGURANÇA: Sanitizar ID rigorosamente para prevenir CSS injection
  const sanitizedId = id.replace(/[^a-zA-Z0-9_-]/g, '');

  // CSS calculado como TEXTO: o efeito abaixo só roda quando o conteúdo muda.
  // (Antes a dependência era um array novo a cada render e o <style> era
  // removido e recriado em toda renderização.)
  const cssRules = React.useMemo(() => {
    const colorConfig = Object.entries(config).filter(
      ([_, itemConfig]) => itemConfig.theme || itemConfig.color
    );
    if (!colorConfig.length || !sanitizedId) {return '';}

    return Object.entries(THEMES)
      .map(([theme, prefix]) => {
        const rules = colorConfig
          .map(([key, itemConfig]) => {
            const color =
              itemConfig.theme?.[theme as keyof typeof itemConfig.theme] ||
              itemConfig.color;
            const sanitized = sanitizeColorValue(color || '');
            // ✅ SEGURANÇA: Sanitizar também a key para prevenir injection
            const sanitizedKey = key.replace(/[^a-zA-Z0-9_-]/g, '');
            return sanitized ? `  --color-${sanitizedKey}: ${sanitized};` : null;
          })
          .filter(Boolean)
          .join('\n');

        return `${prefix} [data-chart="${sanitizedId}"] {\n${rules}\n}`;
      })
      .join('\n');
  }, [config, sanitizedId]);

  // ✅ SEGURANÇA: Criar stylesheet programaticamente ao invés de dangerouslySetInnerHTML.
  // Hook SEMPRE chamado (regras de hooks). Antes vinha depois de `return null`:
  // quando um gráfico passava de "com cores" para "sem cores", o efeito anterior
  // nunca era limpo e o CSS antigo continuava aplicado.
  React.useEffect(() => {
    if (!sanitizedId) {
      logger.error('[Chart] Invalid chart ID after sanitization');
      return;
    }
    if (!cssRules) {return;}

    const styleId = `chart-style-${sanitizedId}`;
    let styleElement = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!styleElement) {
      styleElement = document.createElement('style');
      styleElement.id = styleId;
      document.head.appendChild(styleElement);
    }
    styleElement.textContent = cssRules;

    return () => {
      // Cleanup: remover style element quando componente desmontar
      styleElement?.remove();
    };
  }, [sanitizedId, cssRules]);

  return null;
}

const ChartTooltip = RechartsPrimitive.Tooltip

const ChartTooltipContent = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div"> & {
    active?: boolean
    payload?: unknown[]
    label?: string
    labelFormatter?: (label: unknown, payload: unknown[]) => React.ReactNode
    formatter?: (value: unknown, name: unknown, item: unknown, index: number, payload: unknown) => React.ReactNode
    hideLabel?: boolean
    hideIndicator?: boolean
    indicator?: "line" | "dot" | "dashed"
    nameKey?: string
    labelKey?: string
    labelClassName?: string
    color?: string
  }
>(
  (
    {
      active,
      payload,
      className,
      indicator = "dot",
      hideLabel = false,
      hideIndicator = false,
      label,
      labelFormatter,
      labelClassName,
      formatter,
      color,
      nameKey,
      labelKey,
    },
    ref
  ) => {
    const { config } = useChart()

    const tooltipLabel = React.useMemo(() => {
      if (hideLabel || !payload?.length) {
        return null
      }

      const [item] = payload
      const key = `${labelKey || (item as Record<string, unknown>).dataKey || (item as Record<string, unknown>).name || "value"}`
      const itemConfig = getPayloadConfigFromPayload(config, item, key)
      const value =
        !labelKey && typeof label === "string"
          ? config[label as keyof typeof config]?.label || label
          : itemConfig?.label

      if (labelFormatter) {
        return (
          <div className={cn("font-medium", labelClassName)}>
            {labelFormatter(value, payload) as React.ReactNode}
          </div>
        )
      }

      if (!value) {
        return null
      }

      return <div className={cn("font-medium", labelClassName)}>{value}</div>
    }, [
      label,
      labelFormatter,
      payload,
      hideLabel,
      labelClassName,
      config,
      labelKey,
    ])

    if (!active || !payload?.length) {
      return null
    }

    const nestLabel = payload.length === 1 && indicator !== "dot"

    return (
      <div
        ref={ref}
        className={cn(
          "grid min-w-[8rem] items-start gap-1.5 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl",
          className
        )}
      >
        {!nestLabel ? tooltipLabel : null}
        <div className="grid gap-1.5">
          {payload.map((item, index) => {
            const itemRecord = item as Record<string, unknown>;
            const key = `${nameKey || itemRecord.name || itemRecord.dataKey || "value"}`
            const itemConfig = getPayloadConfigFromPayload(config, item, key)
            const indicatorColor = color || (itemRecord.payload as Record<string, unknown>)?.fill || itemRecord.color

            return (
              <div
                key={itemRecord.dataKey as string}
                className={cn(
                  "flex w-full flex-wrap items-stretch gap-2 [&>svg]:h-2.5 [&>svg]:w-2.5 [&>svg]:text-muted-foreground",
                  indicator === "dot" && "items-center"
                )}
              >
                {formatter && itemRecord?.value !== undefined && itemRecord.name ? (
                  formatter(itemRecord.value, itemRecord.name, item, index, itemRecord.payload) as React.ReactNode
                ) : (
                  <>
                    {itemConfig?.icon ? (
                      <itemConfig.icon />
                    ) : (
                      !hideIndicator && (
                        <div
                          className={cn(
                            "shrink-0 rounded-[2px] border-[--color-border] bg-[--color-bg]",
                            {
                              "h-2.5 w-2.5": indicator === "dot",
                              "w-1": indicator === "line",
                              "w-0 border-[1.5px] border-dashed bg-transparent":
                                indicator === "dashed",
                              "my-0.5": nestLabel && indicator === "dashed",
                            }
                          )}
                          style={
                            {
                              "--color-bg": indicatorColor,
                              "--color-border": indicatorColor,
                            } as React.CSSProperties
                          }
                        />
                      )
                    )}
                    <div
                      className={cn(
                        "flex flex-1 justify-between leading-none",
                        nestLabel ? "items-end" : "items-center"
                      )}
                    >
                      <div className="grid gap-1.5">
                        {nestLabel ? tooltipLabel : null}
                        <span className="text-muted-foreground">
                          {itemConfig?.label || (itemRecord.name as string)}
                        </span>
                      </div>
                      {itemRecord.value !== undefined && (
                        <span className="font-mono font-medium tabular-nums text-foreground">
                          {typeof itemRecord.value === 'number' ? itemRecord.value.toLocaleString() : String(itemRecord.value)}
                        </span>
                      )}
                    </div>
                  </>
                )}
              </div>
            )
          })}
        </div>
      </div>
    )
  }
)
ChartTooltipContent.displayName = "ChartTooltip"

const ChartLegend = RechartsPrimitive.Legend

const ChartLegendContent = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div"> & {
    hideIcon?: boolean
    nameKey?: string
    payload?: Array<Record<string, unknown>>
    verticalAlign?: "top" | "bottom"
  }
>(
  (
    { className, hideIcon = false, payload, verticalAlign = "bottom", nameKey },
    ref
  ) => {
    const { config } = useChart()

    if (!payload || !Array.isArray(payload) || payload.length === 0) {
      return null
    }

    return (
      <div
        ref={ref}
        className={cn(
          "flex items-center justify-center gap-4",
          verticalAlign === "top" ? "pb-3" : "pt-3",
          className
        )}
      >
        {payload.map((item: Record<string, unknown>) => {
          const key = `${nameKey || item.dataKey || "value"}`
          const itemConfig = getPayloadConfigFromPayload(config, item, key)

          return (
            <div
              key={String(item.value)}
              className={cn(
                "flex items-center gap-1.5 [&>svg]:h-3 [&>svg]:w-3 [&>svg]:text-muted-foreground"
              )}
            >
              {itemConfig?.icon && !hideIcon ? (
                <itemConfig.icon />
              ) : (
                <div
                  className="h-2 w-2 shrink-0 rounded-[2px]"
                  style={{
                    backgroundColor: String(item.color || ""),
                  }}
                />
              )}
              {itemConfig?.label}
            </div>
          )
        })}
      </div>
    )
  }
)
ChartLegendContent.displayName = "ChartLegend"

// Helper to extract item config from a payload.
function getPayloadConfigFromPayload(
  config: ChartConfig,
  payload: unknown,
  key: string
) {
  if (typeof payload !== "object" || payload === null) {
    return undefined
  }

  const payloadPayload =
    "payload" in payload &&
    typeof payload.payload === "object" &&
    payload.payload !== null
      ? payload.payload
      : undefined

  let configLabelKey: string = key

  if (
    key in payload &&
    typeof payload[key as keyof typeof payload] === "string"
  ) {
    configLabelKey = payload[key as keyof typeof payload] as string
  } else if (
    payloadPayload &&
    key in payloadPayload &&
    typeof payloadPayload[key as keyof typeof payloadPayload] === "string"
  ) {
    configLabelKey = payloadPayload[
      key as keyof typeof payloadPayload
    ] as string
  }

  return configLabelKey in config
    ? config[configLabelKey]
    : config[key as keyof typeof config]
}

export {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  ChartLegend,
  ChartLegendContent,
  ChartStyle,
}
