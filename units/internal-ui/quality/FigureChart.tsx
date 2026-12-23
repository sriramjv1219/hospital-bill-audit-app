"use client";

import { useState, type KeyboardEvent } from "react";
import { Bar, BarChart, CartesianGrid, Legend, Tooltip, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltipContent } from "@/components/ui/chart";
import {
  chartConfigOf,
  chartPointsOf,
  type FigureRow,
  type FigureSeries,
} from "@/units/internal-ui/quality/figures";
import { useReducedMotion } from "@/units/internal-ui/quality/useReducedMotion";
import { t, tf } from "@/text/catalogue";

/*
 * The chart of one panel (internal-ui W18 step 4; BR5.3; NFR11.3; code-generation Step 41), loaded
 * only through `next/dynamic` on the dashboard and the run page, so Recharts is in no other page.
 * - The drawing is hidden from screen readers (`aria-hidden`): its table is the text alternative.
 *   Recharts' own keyboard layer is off, so nothing inside the hidden part takes focus.
 * - The box around it takes focus. On focus the tooltip opens on the first figure, and the arrow
 *   keys move it; on hover it follows the pointer. Its content is also in the table.
 * - Under reduce motion nothing animates. Each series has a legend label, never colour alone.
 */
export function FigureChart({
  title,
  series,
  rows,
  format,
  percent = false,
}: {
  readonly title: string;
  readonly series: readonly FigureSeries[];
  readonly rows: readonly FigureRow[];
  readonly format: (value: number) => string;
  readonly percent?: boolean;
}) {
  const reduced = useReducedMotion();
  const [focusIndex, setFocusIndex] = useState<number | undefined>(undefined);
  const points = chartPointsOf(rows, series);
  const config = chartConfigOf(series);
  const last = points.length - 1;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (focusIndex === undefined) return;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      setFocusIndex(Math.min(last, focusIndex + 1));
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      setFocusIndex(Math.max(0, focusIndex - 1));
    } else if (event.key === "Escape") {
      setFocusIndex(undefined);
    }
  };

  return (
    <div
      role="group"
      tabIndex={0}
      aria-label={tf("internal.chart.box", { title })}
      data-testid="figure-chart"
      data-animated={reduced ? "false" : "true"}
      data-focus-index={focusIndex ?? ""}
      className="rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      onFocus={() => setFocusIndex((i) => i ?? 0)}
      onBlur={() => setFocusIndex(undefined)}
      onKeyDown={onKeyDown}
    >
      <div aria-hidden="true">
        <ChartContainer config={config}>
          <BarChart data={points} accessibilityLayer={false} margin={{ left: 8, right: 8 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="label" tickLine={false} />
            <YAxis
              tickLine={false}
              width={48}
              {...(percent ? { domain: [0, 1] as [number, number] } : {})}
              tickFormatter={(v: number) => format(v)}
            />
            <Tooltip
              {...(focusIndex !== undefined ? { active: true, defaultIndex: focusIndex } : {})}
              isAnimationActive={!reduced}
              content={<ChartTooltipContent format={format} />}
            />
            <Legend />
            {series.map((s) => (
              <Bar
                key={s.key}
                dataKey={s.key}
                name={s.label}
                fill={`var(--color-${s.key})`}
                isAnimationActive={!reduced}
              />
            ))}
          </BarChart>
        </ChartContainer>
      </div>
      <p className="sr-only">{t("internal.chart.keys")}</p>
    </div>
  );
}
