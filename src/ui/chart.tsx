import { useEffect, useRef } from 'preact/hooks';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';

export interface Series {
    label: string;
    values: number[];
    /** CSS variable holding the colour, e.g. --ok */
    colorVar: string;
}

const cssVar = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export interface Line {
    label: string;
    /** One value per bucket; null where there's no data (the curve skips over it). */
    values: (number | null)[];
    colorVar: string;
    format: (v: number) => string;
}

/** Bucket label → text: labels are UTC buckets (`2026-11-11` or `2026-11-11T14:00`). */
const bucketText = (label: string, hourly: boolean, long = false) => {
    if (hourly) {
        const d = new Date(`${label}:00Z`);
        return long
            ? d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric' })
            : d.toLocaleTimeString(undefined, { hour: 'numeric' });
    }
    return new Date(`${label}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
};

/**
 * Stacked bars, one per bucket, spread evenly across the full width, with an
 * optional smooth line on its own scale (right axis). Colours come from the
 * theme's CSS variables, so the chart follows light/dark mode.
 */
export const StackedBars = ({ labels, series, line, height = 260, hourly }: {
    labels: string[]; series: Series[]; line?: Line; height?: number; hourly: boolean;
}) => {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        // Buckets are categories at 0..n-1, not times, so every bar gets the same room.
        const xs = labels.map((_, i) => i);
        // Stack by summing: the drawn value of each series includes the ones below it.
        const stacked: number[][] = [];
        series.forEach((s, i) => stacked.push(s.values.map((v, j) => v + (i ? stacked[i - 1][j] : 0))));
        const grid = cssVar('--border');
        const text = cssVar('--muted');
        const bars = uPlot.paths.bars!({ size: [0.72, 140], align: 0 });
        const spline = uPlot.paths.spline!();
        // Show as many bucket labels as fit, evenly spaced.
        const ticks = (width: number) => {
            const fit = Math.max(2, Math.floor(width / (hourly ? 64 : 58)));
            const every = Math.max(1, Math.ceil(labels.length / fit));
            return xs.filter(i => i % every === 0);
        };

        let plot: uPlot | null = null;
        const build = () => {
            plot?.destroy();
            const lineColor = line ? cssVar(line.colorVar) : '';
            plot = new uPlot(
                {
                    width: el.clientWidth,
                    height,
                    legend: { show: true },
                    cursor: { drag: { x: false, y: false }, points: { show: !!line } },
                    scales: {
                        x: { time: false, range: () => [-0.5, labels.length - 0.5] },
                        y: { range: (_u, _min, max) => [0, Math.max(1, max * 1.15)] },
                        ...(line && { ms: { range: (_u, _min, max) => [0, Math.max(1, (max || 0) * 1.25)] } }),
                    },
                    axes: [
                        {
                            stroke: text,
                            grid: { show: false },
                            ticks: { stroke: grid },
                            splits: u => ticks(u.bbox.width / devicePixelRatio),
                            values: (_u, splits) => splits.map(i => (labels[i] ? bucketText(labels[i], hourly) : '')),
                        },
                        { stroke: text, grid: { stroke: grid, width: 1 }, ticks: { show: false }, size: 48 },
                        ...(line
                            ? [{ scale: 'ms', side: 1, stroke: lineColor, grid: { show: false }, ticks: { show: false }, size: 60, values: (_u: uPlot, vals: number[]) => vals.map(v => line.format(v)) }]
                            : []),
                    ],
                    series: [
                        { label: hourly ? 'Hour' : 'Day', value: (_u, v) => (v == null || !labels[v] ? '' : bucketText(labels[v], hourly, true)) },
                        // Drawn top layer first so lower layers paint over the stacked totals.
                        ...series
                            .map(s => ({
                                label: s.label,
                                fill: cssVar(s.colorVar),
                                stroke: cssVar(s.colorVar),
                                width: 0,
                                paths: bars,
                                points: { show: false },
                                value: (_u: uPlot, _v: number | null, _si: number, idx: number | null) => (idx == null ? '' : String(s.values[idx] ?? 0)),
                            }))
                            .reverse(),
                        ...(line
                            ? [{
                                  label: line.label,
                                  scale: 'ms',
                                  stroke: lineColor,
                                  width: 2.5,
                                  paths: spline,
                                  spanGaps: true,
                                  points: { show: labels.length <= 40, size: 6, fill: lineColor, stroke: lineColor },
                                  value: (_u: uPlot, v: number | null) => (v == null ? '–' : line.format(v)),
                              }]
                            : []),
                    ],
                },
                [xs, ...stacked.slice().reverse(), ...(line ? [line.values] : [])] as uPlot.AlignedData,
                el
            );
        };
        build();
        const ro = new ResizeObserver(() => plot?.setSize({ width: el.clientWidth, height }));
        ro.observe(el);
        const scheme = window.matchMedia('(prefers-color-scheme: dark)');
        const rebuild = () => build();
        scheme.addEventListener('change', rebuild);
        window.addEventListener('apilogs-theme', rebuild);
        return () => {
            ro.disconnect();
            scheme.removeEventListener('change', rebuild);
            window.removeEventListener('apilogs-theme', rebuild);
            plot?.destroy();
        };
    }, [labels, series, line, height, hourly]);
    return <div class="chart" ref={ref} />;
};
