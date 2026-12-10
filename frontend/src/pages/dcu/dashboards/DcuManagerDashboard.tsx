import { useEffect, useState, type ReactNode } from 'react';
import { Gauge, Percent, Flame, AlertTriangle, AlertOctagon, Factory } from 'lucide-react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts';
import { DashboardHeader, KPICard } from '../../dashboards/DashboardShared';
import { fetchDcuKpis, fetchDcuEntities, fetchDcuCycles, fetchDcuAlerts, type DcuKpisResponse, type DcuEntity, type DcuCycle, type DcuPeriodKpi } from '../../../lib/dcuApi';
import { useTheme } from '../../../context/ThemeContext';
import { getDcuChartPalette } from '../../../lib/chartTheme';

const RECENT_CYCLE_TREND_COUNT = 10;

type PeriodKey = 'month' | 'day' | 'shift';
const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: 'month', label: 'This Month' },
  { key: 'day', label: 'Today' },
  { key: 'shift', label: 'Current Shift' },
];

function fmt(value: number | null | undefined, unit: string, digits = 1): string {
  return value === null || value === undefined ? '—' : `${value.toFixed(digits)}${unit}`;
}

function formatPct(value: number | null): string {
  return value == null ? '—' : `${value.toFixed(1)}%`;
}

function cokeYieldNote(periodData: DcuPeriodKpi): string {
  const value = formatPct(periodData.coke_yield_pct);
  return `Mass-balance coke yield across ${periodData.cycle_count} cycle(s) completed in ${periodData.period_label} → Result: ${value}`;
}

interface Card {
  id: string;
  title: string;
  value: string;
  desc: string;
  icon: ReactNode;
  color: string;
  bg: string;
  note?: string;
}

// Builds the 3 (Month/Today/Shift) Coke Yield cards - the only KPI still
// broken out by calendar period on this dashboard. Fresh Feed Throughput and
// Furnace Efficiency are instantaneous live readings (no period variant -
// see kpi_service.kpi_for_period); Drum Utilization, Coke Off-Spec Rate, and
// Active Faults are shown here as single plant-wide/current values instead.
function cokeYieldPeriodCards(kpiByPeriod: DcuKpisResponse['kpi_by_period'] | undefined): Card[] {
  return PERIODS.map(({ key, label }) => {
    const periodData = kpiByPeriod?.[key];
    return {
      id: `cokeYield__${key}`,
      title: `Coke Yield (${label})`,
      value: periodData ? formatPct(periodData.coke_yield_pct) : '—',
      desc: periodData ? periodData.period_label : 'Loading',
      icon: <Percent />, color: 'text-dcu-amber-600 dark:text-dcu-amber-400', bg: 'bg-dcu-amber-50 dark:bg-dcu-amber-900/30',
      note: periodData ? cokeYieldNote(periodData) : undefined,
    };
  });
}

export default function DcuManagerDashboard() {
  const { theme } = useTheme();
  const chart = getDcuChartPalette(theme === 'dark');
  const [kpis, setKpis] = useState<DcuKpisResponse | null>(null);
  const [entities, setEntities] = useState<DcuEntity[]>([]);
  const [cycleTrend, setCycleTrend] = useState<{ cycleId: string; yieldPct: number }[] | null>(null);
  const [criticalFaultsCount, setCriticalFaultsCount] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([fetchDcuKpis(), fetchDcuEntities(), fetchDcuCycles(undefined, 30), fetchDcuAlerts('Open')])
      .then(([k, e, cycles, openAlerts]) => {
        if (cancelled) return;
        setKpis(k);
        setEntities(e);
        setCriticalFaultsCount(openAlerts.filter((a) => a.severity === 'Critical').length);
        const completed = cycles
          .filter((c): c is DcuCycle & { fresh_feed_processed_tons: number; coke_produced_tons: number } =>
            c.status === 'Completed' && c.fresh_feed_processed_tons != null && c.coke_produced_tons != null)
          .slice(0, RECENT_CYCLE_TREND_COUNT)
          .reverse();
        setCycleTrend(completed.map((c) => ({ cycleId: c.cycle_id, yieldPct: (c.coke_produced_tons / c.fresh_feed_processed_tons) * 100 })));
      })
      .catch(() => {
        // Non-critical for this panel - leave as null (renders '—'/empty).
      });
    return () => { cancelled = true; };
  }, []);

  const plant = kpis?.plant;
  const kpiByPeriod = kpis?.kpi_by_period;
  const drumEntities = entities.filter((e) => e.kind === 'drum');
  const runningDrums = drumEntities.filter((e) => e.status === 'Running').length;
  const totalDrums = drumEntities.length;

  const cards: Card[] = [
    { id: 'freshFeedThroughput__flat', title: 'Fresh Feed Throughput (Live)', value: fmt(plant?.fresh_feed_throughput_tph, ' t/h', 0), desc: 'Current furnace feed rate', icon: <Gauge />, color: 'text-dcu-steel-600 dark:text-dcu-steel-400', bg: 'bg-dcu-steel-50 dark:bg-dcu-steel-900/30', note: 'How much fresh feed the furnace is processing right now — a live reading, not an average.' },
    { id: 'furnaceEfficiency__flat', title: 'Furnace Efficiency (Live)', value: fmt(plant?.furnace_efficiency_pct, '%'), desc: 'Simplified heat balance', icon: <Flame />, color: 'text-dcu-amber-600 dark:text-dcu-amber-400', bg: 'bg-dcu-amber-50 dark:bg-dcu-amber-900/30', note: '% of the fuel gas\'s energy that actually goes into heating the feed (simplified heat balance).' },
    ...cokeYieldPeriodCards(kpiByPeriod),
    { id: 'drumUtilization__flat', title: 'Drum Utilization', value: fmt(plant?.drum_utilization_pct, '%'), desc: 'Time spent filling (recent cycles)', icon: <Gauge />, color: 'text-emerald-600 dark:text-emerald-400', bg: 'bg-emerald-50 dark:bg-emerald-900/30', note: '% of a drum\'s cycle time spent actively filling, versus turnaround (steam-out, cooling, decoking).' },
    { id: 'cokeOffSpecRate__flat', title: 'Coke Off-Spec Rate', value: fmt(plant?.coke_off_spec_rate_pct, '%'), desc: 'Recent completed cycles', icon: <AlertTriangle />, color: 'text-dcu-red-600 dark:text-dcu-red-400', bg: 'bg-dcu-red-50 dark:bg-dcu-red-900/30', note: '% of recent completed cycles whose coke quality lab result came back off-spec.' },
    {
      id: 'activeFaults__flat', title: 'Critical Faults',
      value: criticalFaultsCount != null ? String(criticalFaultsCount) : '—',
      desc: 'Currently open critical alerts',
      icon: <AlertOctagon />,
      color: criticalFaultsCount ? 'text-dcu-red-600 dark:text-dcu-red-400' : 'text-dcu-slate-500 dark:text-dcu-slate-400',
      bg: criticalFaultsCount ? 'bg-dcu-red-50 dark:bg-dcu-red-900/30' : 'bg-dcu-slate-50 dark:bg-dcu-slate-800',
      note: 'Currently open DCU alerts with Critical severity — both parameter-deviation alerts and ML fault classifier flags.',
    },
  ];

  const trendAvg = cycleTrend && cycleTrend.length > 0 ? (cycleTrend.reduce((s, p) => s + p.yieldPct, 0) / cycleTrend.length).toFixed(1) : null;
  const trendPeak = cycleTrend && cycleTrend.length > 0 ? Math.max(...cycleTrend.map((p) => p.yieldPct)).toFixed(1) : null;

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <DashboardHeader
        theme="dcu"
        persona="Operations Manager"
        title="Delayed Coker Unit Performance"
        subtitle="Furnace-01, Fractionator-01, Drum-A & Drum-B | Overall Unit Health & Production Overview — illustrative simulated data"
      />

      {/* 1. KPI Cards Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
        {cards.map((c) => (
          <KPICard key={c.id} theme="dcu" title={c.title} value={c.value} trend="flat" trendValue="Normal" desc={c.desc} icon={c.icon} color={c.color} bg={c.bg} note={c.note} floatingTooltip />
        ))}
      </div>

      {/* 2. Main content split grid (Chart + Side panels) */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">

        {/* CHARTS CONTAINER (Left 2/3) */}
        <div className="lg:col-span-2 bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-200 dark:border-dcu-slate-700 shadow-sm p-6 flex flex-col">
          <div className="flex justify-between items-start mb-6">
            <div>
              <h2 className="text-lg font-bold text-dcu-slate-900 dark:text-dcu-slate-50">Coke Yield Trend (Last {RECENT_CYCLE_TREND_COUNT} Cycles)</h2>
              <p className="text-xs text-dcu-slate-400 dark:text-dcu-slate-500 mt-0.5">Mass-balance coke yield per completed drum cycle</p>
            </div>
            <div className="flex gap-4 text-sm bg-dcu-slate-50 dark:bg-dcu-slate-800 border border-dcu-slate-100 dark:border-dcu-slate-800 rounded-lg p-3 shrink-0">
              <div>
                <div className="text-dcu-slate-500 dark:text-dcu-slate-400 text-2xs font-bold uppercase tracking-wider">Recent Avg</div>
                <div className="font-extrabold text-dcu-slate-900 dark:text-dcu-slate-50 text-sm">{trendAvg ? `${trendAvg}%` : '—'}</div>
              </div>
              <div className="w-px bg-dcu-slate-200 dark:bg-dcu-slate-700"></div>
              <div>
                <div className="text-dcu-slate-500 dark:text-dcu-slate-400 text-2xs font-bold uppercase tracking-wider">Recent Peak</div>
                <div className="font-extrabold text-dcu-amber-600 dark:text-dcu-amber-400 text-sm">{trendPeak ? `${trendPeak}%` : '—'}</div>
              </div>
            </div>
          </div>

          <div className="h-72 flex-1 min-h-[250px]">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={cycleTrend ?? []}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={chart.grid} />
                <XAxis dataKey="cycleId" stroke={chart.axis} fontSize={10} tickLine={false} axisLine={false} height={30} />
                <YAxis stroke={chart.axis} fontSize={12} tickLine={false} axisLine={false} tickFormatter={(val) => `${val}%`} />
                <Tooltip
                  formatter={(val: number) => `${val.toFixed(1)}%`}
                  contentStyle={{ backgroundColor: chart.tooltipBg, border: `1px solid ${chart.tooltipBorder}`, color: chart.tooltipText }}
                  labelStyle={{ color: chart.tooltipText }}
                />
                <Legend iconType="circle" wrapperStyle={{ fontSize: '11px', color: chart.legendText }} />
                <Line type="monotone" dataKey="yieldPct" name="Coke Yield" stroke={chart.primary} strokeWidth={3} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* SIDE PANELS (Right 1/3) */}
        <div className="flex flex-col gap-6">
          <div className="bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-200 dark:border-dcu-slate-700 shadow-sm p-6">
            <h2 className="text-sm font-bold text-dcu-slate-800 dark:text-dcu-slate-100 uppercase tracking-widest mb-4 flex items-center gap-2">
              <Factory className="text-dcu-steel-500 h-5 w-5" /> Unit Status Summary
            </h2>
            <div className="grid grid-cols-2 gap-y-4 gap-x-2 text-sm">
              <div>
                <div className="text-dcu-slate-400 dark:text-dcu-slate-500 text-xs">Drums Filling</div>
                <div className="font-black text-dcu-slate-800 dark:text-dcu-slate-100 text-base mt-0.5">{runningDrums}/{totalDrums}</div>
              </div>
              <div>
                <div className="text-dcu-slate-400 dark:text-dcu-slate-500 text-xs">Completed Cycles (window)</div>
                <div className="font-black text-dcu-slate-800 dark:text-dcu-slate-100 text-base mt-0.5">{cycleTrend ? cycleTrend.length : '—'}</div>
              </div>
            </div>
          </div>
        </div>
      </div>

    </div>
  );
}
