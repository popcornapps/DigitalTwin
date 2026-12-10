import { useState, useEffect } from 'react';
import { CheckCircle, AlertTriangle, Package, BarChart3 } from 'lucide-react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts';
import { useFilter } from '../../context/FilterContext';
import { fetchPlantCurrentPeriodKpi, fetchRunningBatches, fetchAlerts, fetchBatches, fetchAllBatchKPIs } from '../../lib/api';
import type { PlantPeriodKpi, DeviationAlert, BatchKPIs } from '../../lib/api';
import { DashboardHeader, KPICard } from './DashboardShared';
import { useTheme } from '../../context/ThemeContext';
import { getPharmaChartPalette } from '../../lib/chartTheme';

export default function ManagerDashboard() {
  const { selectedPlant, selectedProduct } = useFilter();
  const { theme } = useTheme();
  const chart = getPharmaChartPalette(theme === 'dark');

  // Real, backed by batch_kpis - a rollup query (mean OEE/Quality/Process
  // Stability across the plant's batches), not a stored column. Only the
  // Manager persona reads this; Operator/QE views are untouched here.

  // Total Production (Current Shift / Today / This Month) - resolves the
  // REAL current shift/day/month (server clock) via
  // fetchPlantCurrentPeriodKpi, not "whichever period is latest in the
  // data" - now that live batch completions carry real timestamps, this
  // genuinely reflects today's calendar date, showing zero rather than a
  // stale period if nothing has completed yet in the current window.
  const [currentShiftKpi, setCurrentShiftKpi] = useState<PlantPeriodKpi | null>(null);
  const [todayKpi, setTodayKpi] = useState<PlantPeriodKpi | null>(null);
  const [thisMonthKpi, setThisMonthKpi] = useState<PlantPeriodKpi | null>(null);
  const [periodKpiError, setPeriodKpiError] = useState<string | null>(null);

  // Production Run Summary side panel - Running Batches count, real live data.
  const [runningBatchCount, setRunningBatchCount] = useState<number | null>(null);

  // Recent Operational Alerts - real, from the Process Parameter Deviation
  // Agent (app.live.deviation_agent / alert_registry), not fake equipment
  // names. Only Open alerts for this plant.
  const [openAlerts, setOpenAlerts] = useState<DeviationAlert[] | null>(null);

  // Plant Performance Trend - real, one point per recent completed batch
  // (real oee_pct vs the golden batch's oee_pct), not a fake 24-hour curve.
  const [batchTrend, setBatchTrend] = useState<{ date: string; batchId: string; current: number; best: number }[] | null>(null);
  const RECENT_BATCH_TREND_COUNT = 10;

  useEffect(() => {
    let cancelled = false;
    setCurrentShiftKpi(null);
    setTodayKpi(null);
    setThisMonthKpi(null);
    setPeriodKpiError(null);
    Promise.all([
      fetchPlantCurrentPeriodKpi(selectedPlant, 'shift'),
      fetchPlantCurrentPeriodKpi(selectedPlant, 'day'),
      fetchPlantCurrentPeriodKpi(selectedPlant, 'month'),
    ])
      .then(([shiftRes, dayRes, monthRes]) => {
        if (cancelled) return;
        setCurrentShiftKpi(shiftRes);
        setTodayKpi(dayRes);
        setThisMonthKpi(monthRes);
      })
      .catch((err) => {
        if (!cancelled) setPeriodKpiError(err instanceof Error ? err.message : String(err));
      });

    setRunningBatchCount(null);
    setOpenAlerts(null);
    Promise.all([fetchRunningBatches(), fetchAlerts('Open')])
      .then(([runningBatches, alerts]) => {
        if (cancelled) return;
        const currentlyRunningIds = new Set(
          runningBatches.filter((b) => b.plant === selectedPlant && b.status === 'Running').map((b) => b.running_batch_id)
        );
        setRunningBatchCount(currentlyRunningIds.size);
        // Only alerts for batches that are STILL Running right now - an
        // Open alert whose batch has since Completed/Stopped no longer
        // reflects a live operational concern for this panel.
        setOpenAlerts(alerts.filter((a) => a.plant === selectedPlant && currentlyRunningIds.has(a.running_batch_id)));
      })
      .catch(() => {
        // Non-critical for this panel - leave as null (renders '—'/empty)
        // rather than surfacing a separate error state.
      });

    setBatchTrend(null);
    // Per-batch OEE - the real recorded value, not a blended composite.
    // OEE is the standard plant-manager "north star" efficiency metric
    // (Availability x Performance x Quality already baked in), a more
    // meaningful trend for this persona than an ad-hoc average.
    const batchPerformance = (k: BatchKPIs) => k.oee_pct;
    Promise.all([fetchBatches('all'), fetchAllBatchKPIs()])
      .then(([batches, kpis]) => {
        if (cancelled) return;
        const kpiByBatchId = new Map(kpis.map((k: BatchKPIs) => [k.batch_id, k]));
        const goldenKpis = kpiByBatchId.get('PAR-GOLDEN');
        const goldenPerformance = goldenKpis ? batchPerformance(goldenKpis) : null;
        // fetchBatches('all') is already sorted newest-first (backend) -
        // take the most recent N, then reverse so the chart reads
        // oldest -> newest left to right.
        const recent = batches
          .filter((b) => b.plant === selectedPlant && b.batch_id !== 'PAR-GOLDEN')
          .slice(0, RECENT_BATCH_TREND_COUNT)
          .reverse();
        setBatchTrend(
          recent
            .map((b) => {
              const batchKpis = kpiByBatchId.get(b.batch_id);
              if (!batchKpis || goldenPerformance === null) return null;
              return { date: b.batch_start_datetime.slice(0, 10), batchId: b.batch_id, current: batchPerformance(batchKpis), best: goldenPerformance };
            })
            .filter((p): p is { date: string; batchId: string; current: number; best: number } => p !== null)
        );
      })
      .catch(() => {
        // Non-critical - leave as null (renders nothing / falls back).
      });

    return () => {
      cancelled = true;
    };
  }, [selectedPlant]);

  const periodKpiNote = (aggregationVerb: string, value: string, periodData: PlantPeriodKpi) =>
    `${aggregationVerb} across ${periodData.batch_count} batches completed in ${periodData.period_label} → Result: ${value}`;

  // Matches backend's MAX_BATCHES_PER_PLANT_PER_DAY (app/live/config.py) -
  // not fetched dynamically, no API exposes it yet; same hardcoded value
  // already shown in the Production Run Summary panel's "Planned runs" card.
  const plannedBatchesPerDay = 20;
  const criticalAlertCount = openAlerts?.filter((a) => a.severity === 'Critical').length ?? 0;

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <DashboardHeader
        persona="Plant Manager"
        title={`${selectedPlant} Performance`}
        subtitle={`Product: ${selectedProduct} | Overall Plant Health & Production Overview`}
      />

      {/* 1. KPI Cards Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-4">
        <KPICard title="OEE (This Month)" value={thisMonthKpi ? `${thisMonthKpi.oee_pct}%` : '—'} trend="flat" trendValue={thisMonthKpi ? thisMonthKpi.period_label : periodKpiError ? 'Error' : 'Loading'} desc="Overall equipment effectiveness" icon={<BarChart3 />} color="text-blue-600 dark:text-blue-400" bg="bg-blue-50 dark:bg-blue-900/30" note={thisMonthKpi ? periodKpiNote('Averaged', `${thisMonthKpi.oee_pct}%`, thisMonthKpi) : undefined} floatingTooltip />
        <KPICard title="OEE (Today)" value={todayKpi ? `${todayKpi.oee_pct}%` : '—'} trend="flat" trendValue={todayKpi ? todayKpi.period_label : periodKpiError ? 'Error' : 'Loading'} desc="Overall equipment effectiveness" icon={<BarChart3 />} color="text-blue-600 dark:text-blue-400" bg="bg-blue-50 dark:bg-blue-900/30" note={todayKpi ? periodKpiNote('Averaged', `${todayKpi.oee_pct}%`, todayKpi) : undefined} floatingTooltip />
        <KPICard title="OEE (Current Shift)" value={currentShiftKpi ? `${currentShiftKpi.oee_pct}%` : '—'} trend="flat" trendValue={currentShiftKpi ? currentShiftKpi.period_label : periodKpiError ? 'Error' : 'Loading'} desc="Overall equipment effectiveness" icon={<BarChart3 />} color="text-blue-600 dark:text-blue-400" bg="bg-blue-50 dark:bg-blue-900/30" note={currentShiftKpi ? periodKpiNote('Averaged', `${currentShiftKpi.oee_pct}%`, currentShiftKpi) : undefined} floatingTooltip />
        <KPICard title="Quality Score (This Month)" value={thisMonthKpi ? `${thisMonthKpi.quality_score_pct}%` : '—'} trend="flat" trendValue={thisMonthKpi ? thisMonthKpi.period_label : periodKpiError ? 'Error' : 'Loading'} desc="Production quality" icon={<CheckCircle />} color="text-teal-600 dark:text-teal-400" bg="bg-teal-50 dark:bg-teal-900/30" note={thisMonthKpi ? periodKpiNote('Averaged', `${thisMonthKpi.quality_score_pct}%`, thisMonthKpi) : undefined} floatingTooltip />
        <KPICard title="Quality Score (Today)" value={todayKpi ? `${todayKpi.quality_score_pct}%` : '—'} trend="flat" trendValue={todayKpi ? todayKpi.period_label : periodKpiError ? 'Error' : 'Loading'} desc="Production quality" icon={<CheckCircle />} color="text-teal-600 dark:text-teal-400" bg="bg-teal-50 dark:bg-teal-900/30" note={todayKpi ? periodKpiNote('Averaged', `${todayKpi.quality_score_pct}%`, todayKpi) : undefined} floatingTooltip />
        <KPICard title="Quality Score (Current Shift)" value={currentShiftKpi ? `${currentShiftKpi.quality_score_pct}%` : '—'} trend="flat" trendValue={currentShiftKpi ? currentShiftKpi.period_label : periodKpiError ? 'Error' : 'Loading'} desc="Production quality" icon={<CheckCircle />} color="text-teal-600 dark:text-teal-400" bg="bg-teal-50 dark:bg-teal-900/30" note={currentShiftKpi ? periodKpiNote('Averaged', `${currentShiftKpi.quality_score_pct}%`, currentShiftKpi) : undefined} floatingTooltip />
        <KPICard title="Production (This Month)" value={thisMonthKpi ? `${thisMonthKpi.total_production_kg.toLocaleString()} kg` : '—'} trend="flat" trendValue={thisMonthKpi ? thisMonthKpi.period_label : periodKpiError ? 'Error' : 'Loading'} desc="Latest month in the data" icon={<Package />} color="text-indigo-600 dark:text-indigo-400" bg="bg-indigo-50 dark:bg-indigo-900/30" note={thisMonthKpi ? periodKpiNote('Summed', `${thisMonthKpi.total_production_kg.toLocaleString()} kg`, thisMonthKpi) : undefined} floatingTooltip />
        <KPICard title="Production (Today)" value={todayKpi ? `${todayKpi.total_production_kg.toLocaleString()} kg` : '—'} trend="flat" trendValue={todayKpi ? todayKpi.period_label : periodKpiError ? 'Error' : 'Loading'} desc="Latest day in the data" icon={<Package />} color="text-indigo-600 dark:text-indigo-400" bg="bg-indigo-50 dark:bg-indigo-900/30" note={todayKpi ? periodKpiNote('Summed', `${todayKpi.total_production_kg.toLocaleString()} kg`, todayKpi) : undefined} floatingTooltip />
        <KPICard title="Production (Current Shift)" value={currentShiftKpi ? `${currentShiftKpi.total_production_kg.toLocaleString()} kg` : '—'} trend="flat" trendValue={currentShiftKpi ? currentShiftKpi.period_label : periodKpiError ? 'Error' : 'Loading'} desc="Latest completed shift" icon={<Package />} color="text-indigo-600 dark:text-indigo-400" bg="bg-indigo-50 dark:bg-indigo-900/30" note={currentShiftKpi ? periodKpiNote('Summed', `${currentShiftKpi.total_production_kg.toLocaleString()} kg`, currentShiftKpi) : undefined} floatingTooltip />
        <KPICard title="Active Alerts" value={openAlerts ? String(openAlerts.length) : '—'} trend="flat" trendValue={openAlerts ? (criticalAlertCount > 0 ? `${criticalAlertCount} critical` : 'None critical') : 'Loading'} desc="Current operational warnings" icon={<AlertTriangle />} color="text-amber-600 dark:text-amber-400" bg="bg-amber-50 dark:bg-amber-900/30" />
      </div>

      {/* 2. Main content split grid (Chart + Side panels) */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">

        {/* CHARTS CONTAINER (Left 2/3) */}
        <div className="lg:col-span-2 bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm p-6 flex flex-col">
          {/* Header area of Chart */}
          <div className="flex justify-between items-start mb-6">
            <div>
              <h2 className="text-lg font-bold text-gray-900 dark:text-gray-100">OEE Trend (Last {RECENT_BATCH_TREND_COUNT} Batches)</h2>
              <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">Real OEE per completed batch vs. the golden batch reference</p>
            </div>
            <div className="flex gap-4 text-sm bg-gray-50 dark:bg-gray-800 border border-gray-100 dark:border-gray-800 rounded-lg p-3 shrink-0">
              <div>
                <div className="text-gray-500 dark:text-gray-400 text-2xs font-bold uppercase tracking-wider">Recent Avg</div>
                <div className="font-extrabold text-gray-900 dark:text-gray-100 text-sm">
                  {batchTrend && batchTrend.length > 0
                    ? `${(batchTrend.reduce((sum, p) => sum + p.current, 0) / batchTrend.length).toFixed(1)}%`
                    : '—'}
                </div>
              </div>
              <div className="w-px bg-gray-200 dark:bg-gray-700"></div>
              <div>
                <div className="text-gray-500 dark:text-gray-400 text-2xs font-bold uppercase tracking-wider">Recent Peak</div>
                <div className="font-extrabold text-yellow-600 dark:text-yellow-400 text-sm">
                  {batchTrend && batchTrend.length > 0
                    ? `${Math.max(...batchTrend.map((p) => p.current)).toFixed(1)}%`
                    : '—'}
                </div>
              </div>
            </div>
          </div>

          <div className="h-72 flex-1 min-h-[250px]">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={batchTrend ?? []}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={chart.grid} />
                <XAxis
                  dataKey="date"
                  stroke={chart.axis}
                  tickLine={false}
                  axisLine={false}
                  height={30}
                  interval={0}
                  tick={({ x, y, index }) => {
                    const point = (batchTrend ?? [])[index];
                    return (
                      <g transform={`translate(${x},${y})`}>
                        <text dy={16} textAnchor="middle" fontSize={10} fontWeight={600} fill={chart.axis}>{point?.batchId}</text>
                      </g>
                    );
                  }}
                />
                <YAxis domain={[0, 100]} stroke={chart.axis} fontSize={12} tickLine={false} axisLine={false} tickFormatter={(val) => `${val}%`} />
                <Tooltip
                  cursor={{ strokeDasharray: '3 3' }}
                  content={({ active, payload, label }) => {
                    if (!active || !payload || payload.length === 0) return null;
                    return (
                      <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg shadow-sm px-3 py-2.5 text-xs space-y-1.5 min-w-[160px]">
                        <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-gray-100 dark:border-gray-800">
                          <span className="font-bold text-gray-800 dark:text-gray-200">{label}</span>
                        </div>
                        <div className="space-y-1">
                          {payload.map((entry) => (
                            <div key={entry.name} className="flex items-center justify-between gap-3" style={{ color: entry.color }}>
                              <span>{entry.name}</span>
                              <span className="font-semibold">{Number(entry.value).toFixed(1)}%</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  }}
                />
                <Legend iconType="circle" wrapperStyle={{ fontSize: '11px' }}/>
                <Line type="monotone" dataKey="current" name="OEE" stroke={chart.primary} strokeWidth={3} dot={false} />
                <Line type="monotone" dataKey="best" name="Golden Batch OEE" stroke={chart.reference} strokeWidth={2.5} dot={false} strokeDasharray="4 4" />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* SIDE PANELS (Right 1/3) */}
        <div className="flex flex-col gap-6">
          {/* Top Side Panel Card */}
          <div className="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm p-6">
            <h2 className="text-sm font-bold text-gray-800 dark:text-gray-200 uppercase tracking-widest mb-4 flex items-center gap-2">
              <Package className="text-indigo-500 dark:text-indigo-400 h-5 w-5" /> Production Run Summary
            </h2>
            <div className="grid grid-cols-2 gap-y-4 gap-x-2 text-sm">
              <div>
                <div className="text-gray-400 dark:text-gray-500 text-xs">Running Batches</div>
                <div className="font-black text-gray-800 dark:text-gray-200 text-base mt-0.5">{runningBatchCount ?? '—'}</div>
              </div>
              <div>
                <div className="text-gray-400 dark:text-gray-500 text-xs">Completed today</div>
                <div className="font-black text-gray-800 dark:text-gray-200 text-base mt-0.5">{todayKpi ? todayKpi.batch_count : '—'}</div>
              </div>
              <div>
                <div className="text-gray-400 dark:text-gray-500 text-xs">Planned runs</div>
                {/* No scheduling/planning concept exists in the backend yet
                    (only completed-historical and currently-running batches)
                    - kept as a placeholder until that data model exists. */}
                <div className="font-black text-gray-800 dark:text-gray-200 text-base mt-0.5">{plannedBatchesPerDay}</div>
              </div>
              <div>
                <div className="text-gray-400 dark:text-gray-500 text-xs">Active Shift</div>
                <div className="font-extrabold text-blue-600 dark:text-blue-400 text-sm mt-0.5">{currentShiftKpi ? currentShiftKpi.period_label : '—'}</div>
              </div>
            </div>
          </div>

          {/* Bottom Side Panel Card (Insights) - Plant Manager has no card here;
              its insights list was removed, and there's nothing else plant-wide
              to show in this slot. */}
        </div>
      </div>
    </div>
  );
}
