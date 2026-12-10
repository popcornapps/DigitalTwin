// DCU Golden Cycle Reference Profile - mirrors Pharma's GoldenBatch.tsx
// layout, but for a fundamentally different selection mechanism: Pharma's
// golden batch is a hardcoded, manually-designated record (GOLDEN_BATCH_ID);
// this page's cycle was automatically selected by comparing 50 generated
// historical candidates on process performance, efficiency, coke yield, and
// quality (see backend/scripts/dcu/generate-golden-cycle). Entirely separate
// from the live no-fault 'Golden Cycle' reference Process Monitoring
// overlays (dcu_registry.get_golden_context) - that stays a live synthetic
// baseline; this is a real, stored, selected cycle.
import { useEffect, useState } from 'react';
import { Award, Activity, FlaskConical, Clock, Loader2, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { KPIInfoModal } from '../../components/KPIInfoModal';
import { DCU_KPI_DEFINITIONS } from '../../lib/dcuKpiDefinitions';
import { stripUnitPrefix } from '../../lib/dcuFormat';
import {
  fetchDcuGoldenCycle, fetchDcuParameterConfig,
  type DcuGoldenCycleResponse, type DcuParameterConfig,
} from '../../lib/dcuApi';

const KPI_ORDER: { id: string; label: string; key: keyof DcuGoldenCycleResponse['kpis']; icon: React.ReactNode; color: string }[] = [
  { id: 'freshFeedThroughput', label: 'Fresh Feed Throughput', key: 'fresh_feed_throughput_tph', icon: <Activity className="h-5 w-5 text-blue-600" />, color: 'bg-blue-50', },
  { id: 'cokeYield', label: 'Coke Yield', key: 'coke_yield_pct', icon: <Activity className="h-5 w-5 text-amber-600" />, color: 'bg-amber-50' },
  { id: 'drumCycleTime', label: 'Drum Cycle Time', key: 'drum_cycle_time_hours', icon: <Clock className="h-5 w-5 text-indigo-600" />, color: 'bg-indigo-50' },
  { id: 'drumUtilization', label: 'Drum Utilization', key: 'drum_utilization_pct', icon: <Activity className="h-5 w-5 text-emerald-600" />, color: 'bg-emerald-50' },
  { id: 'furnaceEfficiency', label: 'Furnace Efficiency', key: 'furnace_efficiency_pct', icon: <Activity className="h-5 w-5 text-orange-600" />, color: 'bg-orange-50' },
  { id: 'cokeOffSpecRate', label: 'Coke Off-Spec Rate', key: 'coke_off_spec_rate_pct', icon: <AlertTriangle className="h-5 w-5 text-rose-600" />, color: 'bg-rose-50' },
];

const COMPONENT_LABELS: Record<string, string> = {
  coke_yield_pct: 'Coke Yield',
  drum_utilization_pct: 'Drum Utilization',
  furnace_efficiency_pct: 'Furnace Efficiency',
  quality_margin_pct: 'Quality Margin (below off-spec limit)',
};

function kpiValue(key: keyof DcuGoldenCycleResponse['kpis'], value: number): string {
  if (key === 'drum_cycle_time_hours') return `${value.toFixed(1)} hrs`;
  if (key === 'fresh_feed_throughput_tph') return `${value.toFixed(0)} t/h`;
  return `${value.toFixed(1)}%`;
}

function KpiCard({ label, value, icon, color, onClick }: { label: string; value: string; icon: React.ReactNode; color: string; onClick?: () => void }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      onClick={onClick}
      className={`text-left bg-slate-50/50 rounded-xl p-4 border border-slate-100 flex flex-col justify-between hover:bg-white hover:shadow-sm transition-all ${onClick ? 'cursor-pointer hover:ring-2 hover:ring-indigo-100' : ''}`}
    >
      <span className="text-xs font-semibold text-gray-500 tracking-wide uppercase">{label}</span>
      <div className="flex items-center justify-between mt-3">
        <div className={`p-2 rounded-lg ${color}`}>{icon}</div>
        <span className="text-lg font-bold text-gray-900">{value}</span>
      </div>
      {onClick && <span className="text-2xs font-semibold text-indigo-400 mt-2">Click for details</span>}
    </Tag>
  );
}

export default function DcuGoldenCycle() {
  const [data, setData] = useState<DcuGoldenCycleResponse | null>(null);
  const [paramConfig, setParamConfig] = useState<DcuParameterConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeKPIId, setActiveKPIId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([fetchDcuGoldenCycle(), fetchDcuParameterConfig()])
      .then(([goldenCycle, cfg]) => {
        if (cancelled) return;
        setData(goldenCycle);
        setParamConfig(cfg);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, []);

  if (loading) {
    return (
      <div className="max-w-7xl mx-auto flex flex-col items-center justify-center h-96 gap-3 text-gray-500">
        <Loader2 className="animate-spin" size={28} />
        <p className="text-sm font-medium">Loading the Golden Cycle record…</p>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="max-w-7xl mx-auto">
        <div className="bg-red-50 border border-red-200 rounded-xl p-6 flex items-start gap-3">
          <AlertTriangle className="text-red-500 mt-0.5 shrink-0" size={20} />
          <div>
            <h2 className="text-sm font-bold text-red-800">Could not load the Golden Cycle</h2>
            <p className="text-xs text-red-700 mt-1 leading-relaxed">{error ?? 'Unknown error'}</p>
          </div>
        </div>
      </div>
    );
  }

  const { cycle, lab_result: labResult, points, kpis, filling_window: fillingWindow, score_breakdown: breakdown } = data;
  const durationHrs = `${kpis.drum_cycle_time_hours?.toFixed(1)} hrs`;
  const selectedDate = cycle.started_at.slice(0, 10);

  const fillingPoints = points.filter(
    (p) => p.elapsed_minutes >= fillingWindow.start_minute && p.elapsed_minutes <= fillingWindow.end_minute,
  );
  const optimalParams = paramConfig.map((cfg) => {
    const values = fillingPoints
      .map((p) => p.parameters[cfg.key])
      .filter((v): v is number => v != null);
    if (values.length === 0) return null;
    const avg = values.reduce((a, b) => a + b, 0) / values.length;
    return {
      key: cfg.key, name: cfg.label,
      value: `${avg.toFixed(1)} ${cfg.unit}`,
      range: cfg.reference_range
        ? `${cfg.reference_range.min.toFixed(1)} - ${cfg.reference_range.max.toFixed(1)} ${cfg.unit}`
        : '—',
    };
  }).filter((p): p is NonNullable<typeof p> => p !== null);

  const reasons = breakdown ? [
    {
      title: `Excellent Coke Yield`,
      desc: `${breakdown.components.coke_yield_pct.value.toFixed(1)}% mass-balance coke yield - better than ${breakdown.components.coke_yield_pct.beats_pct_of_others}% of the other candidates considered.`,
    },
    {
      title: `Strong Drum Utilization`,
      desc: `${breakdown.components.drum_utilization_pct.value.toFixed(1)}% of the cycle spent actively filling - better than ${breakdown.components.drum_utilization_pct.beats_pct_of_others}% of the other candidates.`,
    },
    {
      title: `Strong Furnace Efficiency`,
      desc: `${breakdown.components.furnace_efficiency_pct.value.toFixed(1)}% heat-balance efficiency during filling - better than ${breakdown.components.furnace_efficiency_pct.beats_pct_of_others}% of the other candidates.`,
    },
    {
      title: `Comfortable Quality Margin`,
      desc: `Sulphur/VCM measured ${breakdown.components.quality_margin_pct.value.toFixed(1)}% below the off-spec limit (the tighter of the two) - better than ${breakdown.components.quality_margin_pct.beats_pct_of_others}% of the other candidates.`,
    },
  ] : [];

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      {/* Page Header */}
      <div className="flex justify-between items-end border-b border-gray-200 pb-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Award className="h-6 w-6 text-teal-600" /> Golden Cycle Reference Profile
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            The best-performing historical drum cycle on record — illustrative simulated data
          </p>
        </div>
        <div className="flex gap-4 items-center">
          <div className="text-right">
            <div className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1">Golden Cycle</div>
            <div className="text-sm font-bold text-slate-800 font-mono">{stripUnitPrefix(cycle.cycle_id)}</div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column */}
        <div className="lg:col-span-7 space-y-6">

          <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 bg-blue-50 rounded-lg text-blue-600"><Activity className="h-5 w-5" /></div>
              <div>
                <h3 className="font-semibold text-gray-900 text-lg">Golden Cycle Reference Summary</h3>
                <p className="text-xs text-gray-500">Metadata from the generated candidate pool</p>
              </div>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-4 mt-2">
              <div>
                <span className="block text-xs font-semibold text-gray-400 uppercase tracking-wider">Cycle ID</span>
                <span className="text-sm font-bold text-slate-800 font-mono mt-0.5 block">{stripUnitPrefix(cycle.cycle_id)}</span>
              </div>
              <div>
                <span className="block text-xs font-semibold text-gray-400 uppercase tracking-wider">Drum</span>
                <span className="text-sm font-semibold text-slate-700 mt-0.5 block">{stripUnitPrefix(cycle.drum_id)}</span>
              </div>
              <div>
                <span className="block text-xs font-semibold text-gray-400 uppercase tracking-wider">Unit</span>
                <span className="text-sm font-semibold text-slate-700 mt-0.5 block">{cycle.unit_id ?? '—'}</span>
              </div>
              <div>
                <span className="block text-xs font-semibold text-gray-400 uppercase tracking-wider">Date</span>
                <span className="text-sm font-semibold text-slate-700 mt-0.5 block">{selectedDate}</span>
              </div>
              <div>
                <span className="block text-xs font-semibold text-gray-400 uppercase tracking-wider">Cycle Duration</span>
                <span className="text-sm font-semibold text-slate-700 mt-0.5 block flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5 text-gray-400" /> {durationHrs}
                </span>
              </div>
              <div>
                <span className="block text-xs font-semibold text-gray-400 uppercase tracking-wider">Composite Score</span>
                <span className="text-sm font-bold text-teal-600 mt-0.5 block">{(data.score * 100).toFixed(1)} / 100</span>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 bg-indigo-50 rounded-lg text-indigo-600"><Activity className="h-5 w-5" /></div>
              <div>
                <h3 className="font-semibold text-gray-900 text-lg">Optimal Process Parameters</h3>
                <p className="text-xs text-gray-500">This cycle's average value during its filling phase (minute {fillingWindow.start_minute}–{fillingWindow.end_minute}), against the Golden Cycle's own recorded min–max range across that same phase — the same reference dataset used for live alerts and Process Monitoring</p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-100 text-sm">
                <thead>
                  <tr className="text-left text-xs font-semibold text-gray-400 uppercase tracking-wider">
                    <th className="py-2.5">Parameter Name</th>
                    <th className="py-2.5 text-right">Optimal Value</th>
                    <th className="py-2.5 text-right">Reference Range</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50 text-gray-700">
                  {optimalParams.map((param) => (
                    <tr key={param.key} className="hover:bg-slate-50/50">
                      <td className="py-3 font-medium text-slate-800">{param.name}</td>
                      <td className="py-3 text-right font-bold text-slate-900">{param.value}</td>
                      <td className="py-3 text-right text-gray-500 font-mono text-xs">{param.range}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {labResult && (
            <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
              <div className="flex items-center gap-3 mb-4">
                <div className="p-2 bg-rose-50 rounded-lg text-rose-600"><FlaskConical className="h-5 w-5" /></div>
                <h3 className="font-semibold text-gray-900 text-lg">Simulated Lab Result</h3>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <KpiCard label="Sulphur" value={`${labResult.sulphur_pct.toFixed(2)}%`} icon={<FlaskConical className="h-5 w-5 text-rose-600" />} color="bg-rose-50" />
                <KpiCard label="VCM" value={`${labResult.vcm_pct.toFixed(2)}%`} icon={<FlaskConical className="h-5 w-5 text-rose-600" />} color="bg-rose-50" />
                <KpiCard label="Metals" value={`${labResult.metals_ppm.toFixed(0)} ppm`} icon={<FlaskConical className="h-5 w-5 text-rose-600" />} color="bg-rose-50" />
                <KpiCard
                  label="Spec Compliance"
                  value={labResult.off_spec ? 'Off-Spec' : 'On-Spec'}
                  icon={labResult.off_spec ? <AlertTriangle className="h-5 w-5 text-rose-600" /> : <CheckCircle2 className="h-5 w-5 text-emerald-600" />}
                  color={labResult.off_spec ? 'bg-rose-50' : 'bg-emerald-50'}
                />
              </div>
            </div>
          )}
        </div>

        {/* Right Column */}
        <div className="lg:col-span-5 space-y-6">

          <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
            <h3 className="font-semibold text-gray-900 text-lg mb-4 flex items-center gap-2">
              <Activity className="h-5 w-5 text-indigo-500" /> Golden Cycle Performance KPIs
            </h3>
            <div className="grid grid-cols-2 gap-4">
              {KPI_ORDER.map((kpi) => {
                const value = kpis[kpi.key];
                return (
                  <button
                    key={kpi.id}
                    onClick={() => setActiveKPIId(kpi.id)}
                    className="text-left bg-slate-50/50 rounded-xl p-4 border border-slate-100 flex flex-col justify-between hover:bg-white hover:shadow-sm transition-all cursor-pointer hover:ring-2 hover:ring-indigo-100"
                  >
                    <span className="text-xs font-semibold text-gray-500 tracking-wide uppercase">{kpi.label}</span>
                    <div className="flex items-center justify-between gap-2 mt-3">
                      <div className={`p-2 rounded-lg shrink-0 ${kpi.color}`}>{kpi.icon}</div>
                      <span className="text-lg font-bold text-gray-900">{value != null ? kpiValue(kpi.key, value) : '—'}</span>
                    </div>
                    <span className="text-2xs font-semibold text-indigo-400 mt-2">Click for details</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
            <h3 className="font-semibold text-gray-900 text-lg mb-4 flex items-center">
              <CheckCircle2 className="h-5 w-5 mr-2 text-emerald-600" />
              Why This Cycle Was Selected
            </h3>
            <div className="space-y-4">
              {reasons.map((item, index) => (
                <div key={index} className="flex items-start gap-3">
                  <div className="p-1 bg-emerald-50 rounded-full text-emerald-600 mt-0.5 flex-shrink-0">
                    <CheckCircle2 className="h-3.5 w-3.5 stroke-[3]" />
                  </div>
                  <div>
                    <h4 className="text-sm font-semibold text-gray-800">{item.title}</h4>
                    <p className="text-xs text-gray-500 mt-0.5 leading-relaxed">{item.desc}</p>
                  </div>
                </div>
              ))}
            </div>
            <p className="text-2xs text-gray-400 mt-4">
              Selected using an equally-weighted composite of {breakdown ? Object.keys(breakdown.weights).map((k) => COMPONENT_LABELS[`${k}_pct`] ?? k).join(', ') : 'all four factors'} —
              not coke yield alone. {breakdown?.candidates_disqualified_off_spec ?? 0} candidate(s) were disqualified outright for coming back off-spec.
            </p>
          </div>

        </div>
      </div>

      {activeKPIId && DCU_KPI_DEFINITIONS[activeKPIId] && (
        <KPIInfoModal
          kpiDefinition={DCU_KPI_DEFINITIONS[activeKPIId]}
          currentValue={(() => {
            const kpi = KPI_ORDER.find((k) => k.id === activeKPIId);
            const value = kpi ? kpis[kpi.key] : undefined;
            return kpi && value != null ? kpiValue(kpi.key, value) : undefined;
          })()}
          onClose={() => setActiveKPIId(null)}
        />
      )}
    </div>
  );
}
