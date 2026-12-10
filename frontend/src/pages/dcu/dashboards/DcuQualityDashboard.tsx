import { useEffect, useMemo, useState } from 'react';
import { Zap, ShieldAlert, Award, FileText, CheckCircle2, AlertCircle } from 'lucide-react';
import { XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, BarChart, Bar } from 'recharts';
import { DashboardHeader, KPICard } from '../../dashboards/DashboardShared';
import { fetchDcuCycles, fetchDcuCycleDetail, fetchDcuKpis, type DcuCycle, type DcuCycleDetail } from '../../../lib/dcuApi';
import { stripUnitPrefix } from '../../../lib/dcuFormat';
import { useTheme } from '../../../context/ThemeContext';
import { getDcuChartPalette } from '../../../lib/chartTheme';

const RECENT_CYCLE_DETAIL_COUNT = 8;

// Illustrative influence weights on the off-spec outcome - a simplified,
// hand-picked demo chart (same spirit as Pharma's own QUALITY_INFLUENCE_DATA
// placeholder), not a statistically fitted model.
const QUALITY_INFLUENCE_DATA = [
  { parameter: 'Feed Sulphur', influence: 78 },
  { parameter: 'Feed CCR', influence: 64 },
  { parameter: 'Drum Skin Temp Spread', influence: 52 },
  { parameter: 'Cycle Duration', influence: 35 },
  { parameter: 'Drum Pressure', influence: 18 },
];

function incidentNarrative(cycle: DcuCycle): { stage: string; rootCause: string; qualityImpact: string; recommendations: string[] } {
  switch (cycle.fault_label) {
    case 'Off-spec Coke':
      return {
        stage: 'Feed Quality / Furnace',
        rootCause: 'Feed sulphur and/or CCR ran high during this cycle\'s fill window, carrying through into the coke composition.',
        qualityImpact: 'Elevated sulphur/VCM in the simulated lab result, pushing the cycle outside the illustrative spec band.',
        recommendations: [
          'Review the feed quality lab trend for the fill window',
          'Cross-check Furnace-01\'s feed CCR/sulphur readings against the Golden Cycle reference',
          'Flag this cycle\'s coke for a blended/downgraded disposition',
        ],
      };
    case 'Furnace Fouling':
      return {
        stage: 'Furnace-01',
        rootCause: 'Furnace tube skin temperature trended upward while fuel gas flow increased to compensate, consistent with tube fouling.',
        qualityImpact: 'Reduced cracking severity reaching the drum can shift coke yield/quality for cycles fed during this window.',
        recommendations: [
          'Schedule a furnace decoke/clean if the trend continues',
          'Monitor fuel gas flow vs. outlet temperature going forward',
        ],
      };
    case 'Uneven Cooling':
      return {
        stage: 'Drum Cooling',
        rootCause: 'Skin temperature spread across drum elevations stayed wide during cooling instead of converging.',
        qualityImpact: 'Possible uneven coke bed structure; worth a visual check at decoke.',
        recommendations: ['Inspect cooling water distribution for this drum', 'Compare cooling-phase skin temperature spread against recent cycles'],
      };
    default:
      return {
        stage: 'General',
        rootCause: 'No specific root cause pattern identified for this cycle\'s off-spec result.',
        qualityImpact: 'Lab result fell outside the illustrative spec band without a clearly dominant cause.',
        recommendations: ['Review full telemetry history for this cycle in Process Monitoring'],
      };
  }
}

export default function DcuQualityDashboard() {
  const { theme } = useTheme();
  const chart = getDcuChartPalette(theme === 'dark');
  const [cycles, setCycles] = useState<DcuCycle[]>([]);
  const [details, setDetails] = useState<Record<string, DcuCycleDetail>>({});
  const [offSpecRate, setOffSpecRate] = useState<number | null>(null);
  const [activeCycleId, setActiveCycleId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([fetchDcuCycles(undefined, 30), fetchDcuKpis()])
      .then(async ([recentCycles, kpis]) => {
        if (cancelled) return;
        setCycles(recentCycles);
        setOffSpecRate(kpis.plant.coke_off_spec_rate_pct);
        const completed = recentCycles.filter((c) => c.status === 'Completed').slice(0, RECENT_CYCLE_DETAIL_COUNT);
        const detailEntries = await Promise.all(completed.map((c) => fetchDcuCycleDetail(c.cycle_id)));
        if (cancelled) return;
        const byId: Record<string, DcuCycleDetail> = {};
        completed.forEach((c, idx) => { byId[c.cycle_id] = detailEntries[idx]; });
        setDetails(byId);
        const firstOffSpec = completed.find((c) => byId[c.cycle_id]?.lab_result?.off_spec);
        setActiveCycleId(firstOffSpec?.cycle_id ?? completed[0]?.cycle_id ?? null);
      })
      .catch(() => {
        // Non-critical - leave empty.
      });
    return () => { cancelled = true; };
  }, []);

  const completedCycles = cycles.filter((c) => c.status === 'Completed').slice(0, RECENT_CYCLE_DETAIL_COUNT);
  const offSpecCycles = completedCycles.filter((c) => details[c.cycle_id]?.lab_result?.off_spec);
  const onSpecCount = completedCycles.filter((c) => details[c.cycle_id] && !details[c.cycle_id].lab_result?.off_spec).length;
  const activeCycle = completedCycles.find((c) => c.cycle_id === activeCycleId) ?? completedCycles[0] ?? null;
  const activeDetail = activeCycle ? details[activeCycle.cycle_id] : null;
  const activeNarrative = useMemo(() => (activeCycle ? incidentNarrative(activeCycle) : null), [activeCycle]);

  const riskLevel = offSpecRate == null ? 'Unknown' : offSpecRate > 15 ? 'High' : offSpecRate > 5 ? 'Medium' : 'Low';
  const riskColor = riskLevel === 'High' ? 'bg-dcu-red-50 dark:bg-dcu-red-900/30' : riskLevel === 'Medium' ? 'bg-dcu-amber-50 dark:bg-dcu-amber-900/30' : 'bg-emerald-50 dark:bg-emerald-900/30';
  const releaseApproved = !activeDetail?.lab_result?.off_spec;

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <DashboardHeader
        theme="dcu"
        persona="Process/Quality Engineer"
        title="Coke Quality Analytics"
        subtitle="Recent completed drum cycles | Simulated Lab Results & ML Fault Classification — illustrative simulated data"
      />

      {/* 1. KPI Cards Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-4">
        <KPICard theme="dcu" title="Coke Off-Spec Rate" value={offSpecRate != null ? `${offSpecRate.toFixed(1)}%` : '—'} trend="flat" trendValue={offSpecRate && offSpecRate > 10 ? 'Warning' : 'Normal'} desc="Recent completed cycles" icon={<Award />} color="text-dcu-steel-600 dark:text-dcu-steel-400" bg="bg-dcu-steel-50 dark:bg-dcu-steel-900/30" />
        <KPICard
          theme="dcu"
          title="Last Cycle Status"
          value={activeDetail?.lab_result ? (activeDetail.lab_result.off_spec ? 'Off-Spec' : 'On-Spec') : '—'}
          trend="flat" trendValue={riskLevel + ' Risk'}
          desc="Spec band compliance"
          icon={<FileText />}
          color={releaseApproved ? 'text-emerald-600 dark:text-emerald-400' : 'text-dcu-amber-600 dark:text-dcu-amber-400'}
          bg={releaseApproved ? 'bg-emerald-50/50 dark:bg-emerald-900/30' : 'bg-dcu-amber-50/50 dark:bg-dcu-amber-900/30'}
        />
        <KPICard theme="dcu" title="On-Spec Cycles" value={String(onSpecCount)} trend="flat" trendValue="Verified" desc="In recent window" icon={<CheckCircle2 />} color="text-dcu-steel-600 dark:text-dcu-steel-400" bg="bg-dcu-steel-50 dark:bg-dcu-steel-900/30" />
        <KPICard theme="dcu" title="Off-Spec Incidents" value={String(offSpecCycles.length)} trend="flat" trendValue="Log Checked" desc="In recent window" icon={<ShieldAlert />} color="text-dcu-amber-600 dark:text-dcu-amber-400" bg="bg-dcu-amber-50 dark:bg-dcu-amber-900/30" />
        <KPICard theme="dcu" title="Risk Profile" value={`${riskLevel} Risk`} trend="down" trendValue="Monitoring" desc="Assessed off-spec risk" icon={<AlertCircle />} color={riskLevel === 'Low' ? 'text-emerald-700 dark:text-emerald-400' : 'text-dcu-amber-700 dark:text-dcu-amber-400'} bg={riskColor} />
      </div>

      {/* 2. Main content split grid (Chart + Side panels) */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">

        {/* CHARTS CONTAINER (Left 2/3) */}
        <div className="lg:col-span-2 bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-200 dark:border-dcu-slate-700 shadow-sm p-6 flex flex-col">
          <div className="flex justify-between items-start mb-6">
            <div>
              <h2 className="text-lg font-bold text-dcu-slate-900 dark:text-dcu-slate-50 mb-0.5">Critical Quality Drivers</h2>
              <p className="text-xs text-dcu-slate-400 dark:text-dcu-slate-500">Illustrative influence weights on off-spec coke outcomes</p>
            </div>
          </div>
          <div className="h-72 flex-1 min-h-[250px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={QUALITY_INFLUENCE_DATA} layout="vertical" margin={{ top: 5, right: 30, left: 10, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" horizontal vertical={false} stroke={chart.grid} />
                <XAxis type="number" domain={[0, 100]} hide />
                <YAxis dataKey="parameter" type="category" width={140} axisLine={false} tickLine={false} tick={{ fill: chart.axis, fontSize: 11, fontWeight: 600 }} />
                <Tooltip
                  cursor={{ fill: chart.grid, opacity: 0.4 }}
                  contentStyle={{ backgroundColor: chart.tooltipBg, border: `1px solid ${chart.tooltipBorder}`, color: chart.tooltipText }}
                  labelStyle={{ color: chart.tooltipText }}
                />
                <Bar dataKey="influence" name="Influence Weight (%)" fill={chart.primary} radius={[0, 4, 4, 0]} barSize={22} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* SIDE PANELS (Right 1/3) */}
        <div className="flex flex-col gap-6">
          <div className="bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-200 dark:border-dcu-slate-700 shadow-sm p-6 space-y-3.5">
            <h2 className="text-sm font-bold text-dcu-slate-800 dark:text-dcu-slate-100 uppercase tracking-widest flex items-center gap-2">
              <ShieldAlert className="text-dcu-steel-600 dark:text-dcu-steel-400 h-5 w-5" /> Latest Cycle Assessment
            </h2>
            <div className={`p-4 rounded-dcu-card border text-center ${releaseApproved ? 'bg-emerald-50 dark:bg-emerald-900/30 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800' : 'bg-dcu-amber-50/50 dark:bg-dcu-amber-900/30 text-dcu-amber-800 dark:text-dcu-amber-300 border-dcu-amber-200 dark:border-dcu-amber-800'}`}>
              {releaseApproved ? (
                <div className="flex flex-col items-center gap-1">
                  <CheckCircle2 size={24} className="text-emerald-600 dark:text-emerald-400" />
                  <span className="text-xs font-black uppercase tracking-wider mt-1">On-Spec</span>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-1">
                  <AlertCircle size={24} className="text-dcu-amber-600 dark:text-dcu-amber-400" />
                  <span className="text-xs font-black uppercase tracking-wider mt-1">Requires Review</span>
                </div>
              )}
            </div>
            <p className="text-2xs text-dcu-slate-500 dark:text-dcu-slate-400 font-semibold leading-relaxed text-center">
              {activeCycle ? `${stripUnitPrefix(activeCycle.cycle_id)} (${stripUnitPrefix(activeCycle.drum_id)}) — ${activeDetail?.lab_result ? `Sulphur ${activeDetail.lab_result.sulphur_pct.toFixed(2)}%, VCM ${activeDetail.lab_result.vcm_pct.toFixed(2)}%` : 'lab result pending'}` : 'No completed cycle yet.'}
            </p>
          </div>

          <div className="bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-200 dark:border-dcu-slate-700 shadow-sm p-6 flex-1 flex flex-col justify-between">
            <h2 className="text-sm font-bold text-dcu-slate-800 dark:text-dcu-slate-100 uppercase tracking-widest mb-3.5 flex items-center gap-2">
              <Zap className="text-dcu-amber-500 dark:text-dcu-amber-400 h-5 w-5" /> AI Quality Assessment
            </h2>
            <div className="bg-dcu-slate-50 dark:bg-dcu-slate-800 border border-dcu-slate-100 dark:border-dcu-slate-800 rounded-dcu-card p-4 flex-1 flex flex-col justify-center">
              <p className="text-xs text-dcu-slate-600 dark:text-dcu-slate-400 italic font-semibold leading-relaxed">
                "{offSpecRate != null
                  ? `${offSpecRate.toFixed(1)}% of recent completed cycles fell outside the illustrative spec band. ${offSpecCycles.length > 0 ? `Most recent cause: ${incidentNarrative(offSpecCycles[0]).rootCause}` : 'No off-spec cycles in the current window.'}`
                  : 'Awaiting enough completed cycles to assess.'}"
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* 3. Wide Bottom Panel */}
      <div className="bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-200 dark:border-dcu-slate-700 shadow-sm p-6 space-y-4">
        <div className="flex items-center justify-between pl-1">
          <h2 className="text-sm font-bold text-dcu-slate-800 dark:text-dcu-slate-100 uppercase tracking-widest flex items-center gap-2">
            <ShieldAlert className="text-dcu-amber-500 dark:text-dcu-amber-400 h-5 w-5" /> Incident Investigation Log
          </h2>
          <span className="text-xs font-bold text-dcu-slate-500 dark:text-dcu-slate-400 bg-dcu-slate-100 dark:bg-dcu-slate-800 px-2.5 py-0.5 rounded-full">{completedCycles.length} Cycles</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-5">
          <div className="md:col-span-1 space-y-3 max-h-[300px] overflow-y-auto pr-1">
            {completedCycles.map((c) => {
              const isActive = activeCycle?.cycle_id === c.cycle_id;
              const isOffSpec = details[c.cycle_id]?.lab_result?.off_spec;
              return (
                <div
                  key={c.cycle_id}
                  onClick={() => setActiveCycleId(c.cycle_id)}
                  className={`bg-white dark:bg-dcu-slate-900 rounded-dcu-card border p-4 cursor-pointer transition-all hover:bg-dcu-slate-50 hover:dark:bg-dcu-slate-800 ${isActive ? 'border-dcu-steel-500 ring-2 ring-dcu-steel-50 font-bold' : 'border-dcu-slate-200 dark:border-dcu-slate-700'}`}
                >
                  <div className="flex justify-between items-center gap-2 text-2xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 mb-1 min-w-0">
                    <span className="truncate">{stripUnitPrefix(c.cycle_id)}</span>
                    <span className="shrink-0">{stripUnitPrefix(c.drum_id)}</span>
                  </div>
                  <span className="text-xs font-black text-dcu-slate-700 dark:text-dcu-slate-200 block mb-1.5">{c.fault_label}</span>
                  <span className={`inline-flex px-1.5 py-0.5 rounded text-2xs font-black uppercase ${isOffSpec ? 'bg-dcu-red-100 dark:bg-dcu-red-900/40 text-dcu-red-800 dark:text-dcu-red-300' : 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300'}`}>
                    {isOffSpec ? 'Off-Spec' : 'On-Spec'}
                  </span>
                </div>
              );
            })}
            {completedCycles.length === 0 && <p className="text-xs text-dcu-slate-400 dark:text-dcu-slate-500 text-center py-6">No completed cycles yet.</p>}
          </div>

          <div className="md:col-span-2 bg-dcu-slate-50 dark:bg-dcu-slate-800 border border-dcu-slate-100 dark:border-dcu-slate-800 rounded-dcu-card p-5">
            {activeCycle && activeNarrative ? (
              <div className="space-y-4">
                <div className="flex justify-between items-start border-b border-dcu-slate-200 dark:border-dcu-slate-700 pb-2">
                  <div>
                    <h3 className="text-sm font-black text-dcu-slate-800 dark:text-dcu-slate-100">{stripUnitPrefix(activeCycle.cycle_id)} - {activeCycle.fault_label}</h3>
                    <p className="text-2xs text-dcu-slate-400 dark:text-dcu-slate-500 font-bold mt-1">Stage: {activeNarrative.stage} | Drum: {stripUnitPrefix(activeCycle.drum_id)}</p>
                  </div>
                </div>
                <div>
                  <span className="text-2xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-widest block mb-1">Root Cause Analysis</span>
                  <p className="text-xs text-dcu-slate-700 dark:text-dcu-slate-200 leading-relaxed font-semibold bg-white dark:bg-dcu-slate-900 p-3 border border-dcu-slate-200 dark:border-dcu-slate-700 rounded-lg">{activeNarrative.rootCause}</p>
                </div>
                <div>
                  <span className="text-2xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-widest block mb-1">Assessed Quality Impact</span>
                  <p className="text-xs text-dcu-slate-600 dark:text-dcu-slate-400 leading-relaxed font-semibold">{activeNarrative.qualityImpact}</p>
                </div>
                <div>
                  <span className="text-2xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-widest block mb-1">Corrective Recommendations</span>
                  <ul className="list-disc pl-4 space-y-1 mt-1 text-xs text-dcu-steel-700 dark:text-dcu-steel-400 font-bold">
                    {activeNarrative.recommendations.map((rec, i) => <li key={i}>{rec}</li>)}
                  </ul>
                </div>
              </div>
            ) : (
              <div className="text-center text-dcu-slate-400 dark:text-dcu-slate-500 py-10 font-bold text-xs select-none">No cycle selected for root-cause check</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
