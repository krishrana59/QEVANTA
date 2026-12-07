"use client";
import { useId } from "react";
import { OwnerEmpty } from "./owner-ui";

type Day = { date: string };
type Series<T extends Day> = {
  label: string;
  tone: "gold" | "green" | "red" | "blue";
  value: (day: T) => number;
};
const dateLabel = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
function formatDay(value: string) {
  return dateLabel.format(new Date(value + "T12:00:00Z"));
}

export function OwnerTrend<T extends Day>({ title, description, data, series, compact = false, formatValue = String, valuesLabel = "View daily values" }: {
  title: string;
  description?: string;
  data: T[];
  series: readonly Series<T>[];
  compact?: boolean;
  formatValue?: (value: number) => string;
  valuesLabel?: string;
}) {
  const titleId = useId();
  const max = Math.max(0, ...data.flatMap(day => series.map(line => line.value(day))));
  const ceiling = Math.max(4, Math.ceil(max / 4) * 4);
  const height = compact ? 86 : 130;
  const bottom = height + 10;
  const start = Math.max(38, formatValue(ceiling).length * 13 + 10);
  const chartWidth = 586 - start;
  const dayWidth = chartWidth / Math.max(1, data.length);
  const step = Math.max(1, Math.ceil(data.length / 6));
  const barWidth = Math.min(19, dayWidth * .72 / series.length);
  return <section className="panel owner-trend" aria-labelledby={titleId}>
    <h2 id={titleId}>{title}</h2>
    {description && <p className="owner-muted">{description}</p>}
    {max > 0 ? <>
      <ul className="owner-chart-legend">
        {series.map(line => <li key={line.label}><i data-tone={line.tone} aria-hidden />{line.label}</li>)}
      </ul>
      <svg className="owner-chart-svg" viewBox={`0 0 600 ${bottom + 28}`} aria-hidden="true">
        {[0, 1, 2, 3, 4].map(i => {
          const y = bottom - i * height / 4;
          return <g key={i}>
            <line x1={start} y1={y} x2={start + chartWidth} y2={y} />
            <text x={start - 6} y={y + 4} textAnchor="end">{formatValue(i * ceiling / 4)}</text>
          </g>;
        })}
        {data.map((day, i) => {
          const center = start + dayWidth * (i + .5);
          const showLabel = i === 0 || i === data.length - 1 ||
            (i % step === 0 && (data.length - 1 - i) * dayWidth >= 53);
          return <g key={day.date}>
            {series.map((line, index) => {
              const value = line.value(day);
              const barHeight = value / ceiling * height;
              return value > 0 && <rect key={line.label} data-tone={line.tone}
                x={center + barWidth * (index - series.length / 2)}
                y={bottom - barHeight} width={Math.max(.8, barWidth - .8)} height={barHeight} rx={Math.min(2, barWidth / 3)}>
                <title>{formatDay(day.date)} · {line.label} {formatValue(value)}</title>
              </rect>;
            })}
            {showLabel && <text data-intermediate={i !== 0 && i !== data.length - 1 ? true : undefined}
              x={Math.max(start + 12, Math.min(start + chartWidth - 16, center))}
              y={bottom + 19} textAnchor="middle">{formatDay(day.date)}</text>}
          </g>;
        })}
      </svg>
      <details className="owner-chart-values">
        <summary>{valuesLabel}</summary>
        <table>
          <caption className="sr-only">{title}</caption>
          <thead><tr><th scope="col">Date</th>{series.map(line => <th scope="col" key={line.label}>{line.label}</th>)}</tr></thead>
          <tbody>{data.map(day => <tr key={day.date}><th scope="row">{formatDay(day.date)}</th>
            {series.map(line => <td key={line.label}>{formatValue(line.value(day))}</td>)}
          </tr>)}</tbody>
        </table>
      </details>
    </> : <OwnerEmpty>No recorded activity in this period.</OwnerEmpty>}
  </section>;
}

export const orderTrendSeries = [
  { label: "Received", tone: "gold", value: (day: { received: number }) => day.received },
  { label: "Completed", tone: "green", value: (day: { completed: number }) => day.completed },
] as const;
