// Theme-aware recharts color palettes - light/dark pairs the chart-bearing
// pages (both Pharma and Oil & Gas) look up via useTheme() and pass into
// <CartesianGrid>/<XAxis>/<YAxis>/<Tooltip>/<Line>/<Bar>/<ReferenceArea> as
// plain hex props, since recharts takes colors as inline values, not
// Tailwind classes that could pick up a `dark:` variant on their own.
//
// The brand-anchor ("primary") shade is intentionally the SAME hex in both
// themes - matching the reference design system's own chart token table,
// where the mid-range brand shade (steel.600 / Tailwind blue-500) is treated
// as theme-invariant and only the surrounding chrome (grid/axis/tooltip) and
// secondary series shift between the light and dark pair.

export interface ChartPalette {
  grid: string;
  axis: string;
  tooltipBg: string;
  tooltipBorder: string;
  tooltipText: string;
  legendText: string;
  primary: string;
  reference: string;
  positive: string;
  negative: string;
}

export function getDcuChartPalette(isDark: boolean): ChartPalette {
  return isDark
    ? {
        grid: '#313e42', // dcu-slate-700
        axis: '#8fa8b0', // dcu-slate-400
        tooltipBg: '#1c2b2f', // dcu-slate-800
        tooltipBorder: '#313e42', // dcu-slate-700
        tooltipText: '#f5f7f8', // dcu-slate-50
        legendText: '#b8c2ce', // dcu-slate-300
        primary: '#327180', // dcu-steel-600, brand-invariant
        reference: '#f2a93d', // dcu-amber-400 (lighter mirror of amber-500)
        positive: '#10b981', // emerald-500, unchanged (kept stock, see plan)
        negative: '#ff8a85', // dcu-red-400 (lighter mirror of red-600)
      }
    : {
        grid: '#cfd8dc', // dcu-slate-200
        axis: '#6c7b80', // dcu-slate-500
        tooltipBg: '#ffffff',
        tooltipBorder: '#cfd8dc', // dcu-slate-200
        tooltipText: '#0B2025', // dcu-slate-900
        legendText: '#44545A', // dcu-slate-600
        primary: '#327180', // dcu-steel-600
        reference: '#d98c1f', // dcu-amber-500
        positive: '#10b981',
        negative: '#e23438', // dcu-red-600
      };
}

export function getPharmaChartPalette(isDark: boolean): ChartPalette {
  return isDark
    ? {
        grid: '#374151', // gray-700
        axis: '#9ca3af', // gray-400
        tooltipBg: '#1f2937', // gray-800
        tooltipBorder: '#374151', // gray-700
        tooltipText: '#f3f4f6', // gray-100
        legendText: '#d1d5db', // gray-300
        primary: '#3b82f6', // blue-500, brand-invariant
        reference: '#facc15', // yellow-400 (lighter mirror of yellow-500)
        positive: '#10b981',
        negative: '#f87171', // red-400
      }
    : {
        grid: '#e5e7eb', // gray-200
        axis: '#6b7280', // gray-500
        tooltipBg: '#ffffff',
        tooltipBorder: '#e5e7eb', // gray-200
        tooltipText: '#111827', // gray-900
        legendText: '#374151', // gray-700
        primary: '#3b82f6', // blue-500
        reference: '#eab308', // yellow-500
        positive: '#10b981',
        negative: '#ef4444', // red-500
      };
}
