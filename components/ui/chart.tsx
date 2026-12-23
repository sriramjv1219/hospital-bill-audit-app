"use client";

import { createContext, useContext, type CSSProperties, type ReactElement } from "react";
import { ResponsiveContainer } from "recharts";
import { cn } from "@/components/ui/cn";

/*
 * Chart parts (shadcn/ui's chart, copied and trimmed; internal-ui code-generation Step 41; NFR7.3,
 * security-design section 2). The colour of each series is a CSS custom property set in the
 * container's `style` attribute (`--color-<key>`), which the policy's `style-src-attr` allows; no
 * `<style>` element is rendered, so the part needs no nonce. The design system has one light theme,
 * so shadcn's theme map is dropped. Imported only by the chart pages' `next/dynamic` chunk.
 */

/** One series of a chart: its words and its colour (a design-system colour variable). */
export type ChartConfig = Readonly<
  Record<string, { readonly label: string; readonly color: string }>
>;

const ChartContext = createContext<ChartConfig>({});

/** The chart's series, for the tooltip. */
export function useChartConfig(): ChartConfig {
  return useContext(ChartContext);
}

/** The colour variables of `config`, as the container's inline style. */
export function chartStyle(config: ChartConfig): CSSProperties {
  const style: Record<string, string> = {};
  for (const [key, { color }] of Object.entries(config)) {
    if (/^[a-z][a-zA-Z0-9]*$/.test(key)) style[`--color-${key}`] = color;
  }
  return style as CSSProperties;
}

/** The chart's box: the colour variables, then a container that follows the box's width. */
export function ChartContainer({
  config,
  className,
  height = 260,
  children,
}: {
  readonly config: ChartConfig;
  readonly className?: string;
  readonly height?: number;
  readonly children: ReactElement;
}) {
  return (
    <ChartContext.Provider value={config}>
      <div
        data-slot="chart"
        className={cn("w-full text-xs text-foreground", className)}
        style={chartStyle(config)}
      >
        <ResponsiveContainer width="100%" height={height} initialDimension={{ width: 600, height }}>
          {children}
        </ResponsiveContainer>
      </div>
    </ChartContext.Provider>
  );
}

/** One entry of a tooltip's payload, as Recharts hands it over. */
export interface TooltipEntry {
  readonly dataKey?: string | number;
  readonly value?: unknown;
}

/** The tooltip box: the row's label, then each series' words and figure. */
export function ChartTooltipContent({
  active,
  payload,
  label,
  format,
}: {
  readonly active?: boolean;
  readonly payload?: readonly TooltipEntry[];
  readonly label?: string | number;
  readonly format: (value: number) => string;
}) {
  const config = useChartConfig();
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div
      data-slot="chart-tooltip"
      className="rounded-md border border-border-input/60 bg-background px-3 py-2 shadow-md"
    >
      <p className="font-semibold">{label}</p>
      <ul>
        {payload.map((entry) => {
          const key = String(entry.dataKey ?? "");
          const value = typeof entry.value === "number" ? format(entry.value) : undefined;
          if (value === undefined) return null;
          return (
            <li key={key}>
              {config[key]?.label ?? key}: {value}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
