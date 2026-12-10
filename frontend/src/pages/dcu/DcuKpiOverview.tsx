import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Sparkles, CheckCircle2 } from 'lucide-react';
import { DcuAiModeToggle } from '../../components/DcuAiModeToggle';
import { DcuSelect } from '../../components/DcuSelect';
import { stripUnitPrefix } from '../../lib/dcuFormat';
import {
  fetchDcuKpis, fetchDcuUnits, fetchDcuKpiPrediction, fetchDcuGoldenCycle,
  type DcuKpisResponse, type DcuKpiPredictionResponse, type DcuKpiAssessment, type DcuKpiSnapshot,
} from '../../lib/dcuApi';
import { LIVE_POLL_INTERVAL_MS, DCU_URGENCY_STYLE as URGENCY_STYLE } from '../../lib/liveBatchConstants';

// Standalone KPI view reachable by all 3 personas (unlike the same cards
// embedded in DcuManagerDashboard, which only Operations Manager sees) -
// reuses the exact fetch/definition/modal pattern, just as its own page.

const CONFIDENCE_BADGE: Record<string, string> = {
  Low: 'bg-dcu-slate-100 dark:bg-dcu-slate-800 text-dcu-slate-500 dark:text-dcu-slate-400',
  Medium: 'bg-dcu-amber-50 dark:bg-dcu-amber-900/30 text-dcu-amber-700 dark:text-dcu-amber-400',
  High: 'bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400',
};

// Same shortfall thresholds as backend/app/dcu/alert_service.py's
// KPI_PREDICTION_WARNING_THRESHOLD_PCT/CRITICAL_THRESHOLD_PCT - duplicated
// (not imported, there's no shared frontend/backend constants module) so the
// severity coloring shown here always means the same thing as what would
// actually trigger a dcu_kpi_prediction alert.
const DCU_KPI_PREDICTION_WARNING_THRESHOLD_PCT = 5.0;
const DCU_KPI_PREDICTION_CRITICAL_THRESHOLD_PCT = 15.0;

// Predicted-final-KPI cards for the current cycle. 'Coke Quality' (rendered
// separately below) is the same underlying concept as cokeOffSpecRate -
// derived from predicted Sulphur%/VCM% via the Golden Cycle's own spec-
// margin formula, not a new quality concept. `higherIsBetter` drives the
// Golden-deviation severity color - Drum Cycle Time is deliberately excluded
// (false), same as the backend's own KPI-prediction alerting: there's no
// clear "bad direction" for it in this simulator.
const PREDICTION_CARDS: { kpiId: string; label: string; key: 'coke_yield_pct' | 'drum_cycle_time_hours' | 'drum_utilization_pct' | 'furnace_efficiency_pct'; unit: string; higherIsBetter: boolean }[] = [
  { kpiId: 'cokeYield', label: 'Coke Yield', key: 'coke_yield_pct', unit: '%', higherIsBetter: true },
  { kpiId: 'drumCycleTime', label: 'Cycle Time', key: 'drum_cycle_time_hours', unit: ' hrs', higherIsBetter: false },
  { kpiId: 'drumUtilization', label: 'Utilization', key: 'drum_utilization_pct', unit: '%', higherIsBetter: true },
  { kpiId: 'furnaceEfficiency', label: 'Furnace Efficiency', key: 'furnace_efficiency_pct', unit: '%', higherIsBetter: true },
];

export default function DcuKpiOverview() {
  const [units, setUnits] = useState<string[]>([]);
  const [selectedUnitId, setSelectedUnitId] = useState<string | null>(null);
  const [kpis, setKpis] = useState<DcuKpisResponse | null>(null);
  const [kpiPredictions, setKpiPredictions] = useState<Record<string, DcuKpiPredictionResponse>>({});
  // Golden Cycle stays global (not per-unit, by design) - fetched once, not
  // polled, since it only changes when the reference is explicitly
  // regenerated (scripts/dcu/generate-golden-cycle), not every tick.
  const [goldenKpis, setGoldenKpis] = useState<DcuKpiSnapshot | null>(null);
  const actionRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [highlightedActionKey, setHighlightedActionKey] = useState<string | null>(null);
  const highlightTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const jumpToRecommendedAction = (key: string) => {
    actionRefs.current[key]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (highlightTimeoutRef.current) clearTimeout(highlightTimeoutRef.current);
    setHighlightedActionKey(key);
    highlightTimeoutRef.current = setTimeout(() => setHighlightedActionKey(null), 1500);
  };

  useEffect(() => {
    let cancelled = false;
    fetchDcuUnits()
      .then((unitList) => {
        if (cancelled) return;
        setUnits(unitList);
        setSelectedUnitId((prev) => prev ?? unitList[0] ?? null);
      })
      .catch(() => {});
    fetchDcuGoldenCycle().then((r) => { if (!cancelled) setGoldenKpis(r.kpis); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Re-fetches (and resets to null first, so stale data from the previously
  // selected unit can't flash while the new unit's response is in flight)
  // every time selectedUnitId changes, in addition to the regular poll.
  useEffect(() => {
    if (!selectedUnitId) return;
    let cancelled = false;
    setKpis(null);
    const load = () => fetchDcuKpis(selectedUnitId).then((k) => { if (!cancelled) setKpis(k); }).catch(() => {});
    load();
    const interval = setInterval(load, LIVE_POLL_INTERVAL_MS);
    return () => { cancelled = true; clearInterval(interval); };
  }, [selectedUnitId]);

  // Predicted final-cycle KPIs, one fetch per drum in the selected unit -
  // keyed off a stable comma-joined id list (not `kpis` itself, which is a
  // new object reference every poll tick and would otherwise restart this
  // effect's own interval constantly).
  const drumIdsKey = kpis?.by_drum ? Object.keys(kpis.by_drum).join(',') : '';
  useEffect(() => {
    const drumIds = drumIdsKey ? drumIdsKey.split(',') : [];
    if (drumIds.length === 0) return;
    let cancelled = false;
    const load = () => {
      Promise.all(drumIds.map((id) =>
        fetchDcuKpiPrediction(id)
          .then((r) => [id, r] as const)
          .catch(() => [id, { available: false, kpis: null }] as const),
      )).then((results) => {
        if (cancelled) return;
        setKpiPredictions(Object.fromEntries(results));
      });
    };
    load();
    const interval = setInterval(load, LIVE_POLL_INTERVAL_MS);
    return () => { cancelled = true; clearInterval(interval); };
  }, [drumIdsKey]);

  const byDrum = kpis?.by_drum;

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col md:flex-row justify-between md:items-end gap-4 border-b border-dcu-slate-200 dark:border-dcu-slate-700 pb-3">
        <div>
          <h1 className="text-2xl font-bold font-dcuDisplay text-dcu-slate-900 dark:text-dcu-slate-50">DCU KPIs</h1>
          <div className="flex items-center gap-2 mt-1">
            <p className="text-sm text-dcu-slate-500 dark:text-dcu-slate-400">KPIs for</p>
            <DcuSelect
              size="sm"
              value={selectedUnitId ?? ''}
              onChange={setSelectedUnitId}
              options={units.map((u) => ({ value: u, label: u }))}
            />
          </div>
          <p className="text-xs text-dcu-slate-400 dark:text-dcu-slate-500 mt-1">
            Predicted final-cycle KPIs for the selected DCU, recomputed continuously in the background — illustrative simulated data
          </p>
        </div>
        <DcuAiModeToggle />
      </div>

      {byDrum && Object.keys(byDrum).length > 0 && (
        <div>
          <h2 className="text-xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-widest mb-3 flex items-center gap-1.5">
            <Sparkles size={12} className="text-dcu-steel-400" /> {selectedUnitId ?? 'Unit'} — Predicted Final KPIs (Current Cycle)
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {PREDICTION_CARDS.map(({ kpiId, label, key, unit, higherIsBetter }) => {
              const goldenValue = goldenKpis?.[key] ?? null;
              return (
                <div key={kpiId} className="bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-200 dark:border-dcu-slate-700 shadow-sm p-4">
                  <h3 className="text-sm font-bold text-dcu-slate-800 dark:text-dcu-slate-100 mb-3">{label}</h3>
                  <div className="space-y-2.5">
                    {Object.keys(byDrum).map((drumId) => {
                      const prediction = kpiPredictions[drumId];
                      const k = prediction?.kpis;
                      if (!k) {
                        return (
                          <div key={drumId} className="flex items-center justify-between gap-2 text-2xs text-dcu-slate-400 dark:text-dcu-slate-500 italic">
                            <span className="font-bold uppercase tracking-wide not-italic text-dcu-slate-500 dark:text-dcu-slate-400">{stripUnitPrefix(drumId)}</span>
                            {prediction?.available === false ? 'Forecast available once 30 min of history exist' : 'Loading forecast…'}
                          </div>
                        );
                      }
                      const value = k[key];
                      const deviationPct = goldenValue ? ((value.predicted - goldenValue) / Math.abs(goldenValue)) * 100 : null;
                      const shortfallPct = higherIsBetter && deviationPct != null ? -deviationPct : null;
                      const severity = shortfallPct == null ? null
                        : shortfallPct >= DCU_KPI_PREDICTION_CRITICAL_THRESHOLD_PCT ? 'critical'
                        : shortfallPct >= DCU_KPI_PREDICTION_WARNING_THRESHOLD_PCT ? 'warning' : 'normal';
                      return (
                        <div key={drumId} className="flex items-center justify-between gap-3 pb-2.5 border-b border-dcu-slate-50 dark:border-dcu-slate-800 last:border-0 last:pb-0">
                          <span className="text-2xs font-bold text-dcu-slate-500 dark:text-dcu-slate-400 uppercase tracking-wide shrink-0">{stripUnitPrefix(drumId)}</span>
                          <div className="text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              <span className="text-2xs text-dcu-slate-400 dark:text-dcu-slate-500">Predicted</span>
                              <span className="text-sm font-bold text-dcu-slate-900 dark:text-dcu-slate-50">{value.predicted.toFixed(1)}{unit}</span>
                              <span className={`px-1.5 py-0.5 rounded text-2xs font-semibold ${CONFIDENCE_BADGE[value.confidence]}`}>{value.confidence}</span>
                            </div>
                            {goldenValue != null && (
                              <p className={`text-2xs mt-0.5 ${
                                severity === 'critical' ? 'text-dcu-red-600 dark:text-dcu-red-400 font-semibold' : severity === 'warning' ? 'text-dcu-amber-600 dark:text-dcu-amber-400 font-semibold' : 'text-dcu-slate-400 dark:text-dcu-slate-500'
                              }`}>
                                Golden: {goldenValue.toFixed(1)}{unit}{deviationPct != null && ` (${deviationPct > 0 ? '+' : ''}${deviationPct.toFixed(1)}%)`}
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            <div className="bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-200 dark:border-dcu-slate-700 shadow-sm p-4">
              <h3 className="text-sm font-bold text-dcu-slate-800 dark:text-dcu-slate-100 mb-3">Coke Quality</h3>
              <div className="space-y-2.5">
                {Object.keys(byDrum).map((drumId) => {
                  const k = kpiPredictions[drumId]?.kpis;
                  if (!k) return (
                    <div key={drumId} className="text-2xs text-dcu-slate-400 dark:text-dcu-slate-500 italic">
                      <span className="font-bold uppercase tracking-wide not-italic text-dcu-slate-500 dark:text-dcu-slate-400 mr-1.5">{stripUnitPrefix(drumId)}</span>
                      Loading forecast…
                    </div>
                  );
                  return (
                    <div key={drumId} className="flex items-center justify-between gap-3 pb-2.5 border-b border-dcu-slate-50 dark:border-dcu-slate-800 last:border-0 last:pb-0">
                      <span className="text-2xs font-bold text-dcu-slate-500 dark:text-dcu-slate-400 uppercase tracking-wide shrink-0">{stripUnitPrefix(drumId)}</span>
                      <div className="text-right">
                        <span className={`text-sm font-bold flex items-center justify-end gap-1 ${k.quality.off_spec_predicted ? 'text-dcu-red-600 dark:text-dcu-red-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                          {k.quality.off_spec_predicted ? <AlertTriangle size={12} /> : <CheckCircle2 size={12} />}
                          {k.quality.off_spec_predicted ? 'Off-Spec Risk' : 'On-Spec'}
                        </span>
                        <span className={`inline-block mt-0.5 px-1.5 py-0.5 rounded text-2xs font-semibold ${CONFIDENCE_BADGE[k.quality.confidence]}`}>
                          {k.quality.confidence}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          <p className="text-2xs text-dcu-slate-400 dark:text-dcu-slate-500 mt-2">
            Forecast of each drum's CURRENT cycle final outcome, compared against the Golden Cycle — illustrative simulated model, not a real refinery forecast.
          </p>
        </div>
      )}

      {byDrum && Object.keys(byDrum).length > 0 && (() => {
        const flagged: { drumId: string; label: string; assessment: DcuKpiAssessment }[] = [];
        Object.keys(byDrum).forEach((drumId) => {
          const k = kpiPredictions[drumId]?.kpis;
          if (!k) return;
          PREDICTION_CARDS.forEach(({ label, key }) => {
            if (k[key].assessment) flagged.push({ drumId, label, assessment: k[key].assessment! });
          });
          if (k.quality.assessment) flagged.push({ drumId, label: 'Coke Quality', assessment: k.quality.assessment });
        });
        if (flagged.length === 0) return null;
        return (
          <div>
            <h2 className="text-xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-widest mb-3 flex items-center gap-1.5">
              <AlertTriangle size={12} className="text-dcu-red-400" /> Active KPI Alerts &amp; Reasoning
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {flagged.map(({ drumId, label, assessment }) => {
                const cardKey = `${drumId}-${label}`;
                return (
                <div key={cardKey} className="bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-200 dark:border-dcu-slate-700 p-5 space-y-4">
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-sm font-bold text-dcu-slate-900 dark:text-dcu-slate-50">{stripUnitPrefix(drumId)} — {label} Investigation</h3>
                        {/* Same honesty signal as Pharma's Final Outcome
                            Investigation card - which path actually produced
                            the text below (app.dcu.ai_mode / dcu_llm_agent). */}
                        <span className={`px-2 py-0.5 rounded-full text-2xs font-bold ${
                          assessment.reasoning_source === 'llm' ? 'bg-dcu-steel-600 text-white' : 'bg-dcu-slate-200 dark:bg-dcu-slate-700 text-dcu-slate-600 dark:text-dcu-slate-400'
                        }`}>
                          {assessment.reasoning_source === 'llm' ? 'AI Generated' : 'Static Template'}
                        </span>
                      </div>
                      <p className="text-xs text-dcu-slate-800 dark:text-dcu-slate-100 mt-1.5 font-medium leading-relaxed">{assessment.observation}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {assessment.urgency && (
                        <button
                          type="button"
                          onClick={() => jumpToRecommendedAction(cardKey)}
                          title="Jump to Recommended Action"
                          className={`px-2.5 py-1 rounded-full text-2xs font-bold cursor-pointer hover:opacity-90 transition-opacity ${URGENCY_STYLE[assessment.urgency] ?? 'bg-dcu-slate-100 dark:bg-dcu-slate-800 text-dcu-slate-600 dark:text-dcu-slate-400'}`}
                        >
                          {assessment.urgency}
                        </button>
                      )}
                      <span className={`px-2.5 py-1 rounded-full text-2xs font-bold ${
                        assessment.severity === 'Critical' ? 'bg-dcu-red-100 dark:bg-dcu-red-900/40 text-dcu-red-800 dark:text-dcu-red-300' : 'bg-dcu-amber-100 dark:bg-dcu-amber-900/40 text-dcu-amber-800 dark:text-dcu-amber-300'
                      }`}>
                        {assessment.severity}
                      </span>
                    </div>
                  </div>

                  {assessment.likely_root_cause && (
                    <div>
                      <h4 className="text-xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider mb-1">Likely Root Cause</h4>
                      <p className="text-xs text-dcu-slate-700 dark:text-dcu-slate-200 leading-relaxed">{assessment.likely_root_cause}</p>
                    </div>
                  )}

                  {assessment.recommended_action && (
                    <div
                      ref={(el) => { actionRefs.current[cardKey] = el; }}
                      className={`bg-dcu-steel-50 dark:bg-dcu-steel-900/30 border rounded-lg p-3 transition-shadow duration-300 ${
                        highlightedActionKey === cardKey ? 'border-dcu-steel-400 ring-2 ring-dcu-steel-300' : 'border-dcu-steel-100 dark:border-dcu-steel-800'
                      }`}
                    >
                      <h4 className="text-2xs font-bold text-dcu-steel-700 dark:text-dcu-steel-400 uppercase tracking-wider mb-1">Recommended Action</h4>
                      <p className="text-xs text-dcu-steel-900 dark:text-dcu-steel-200 leading-relaxed">{assessment.recommended_action}</p>
                    </div>
                  )}

                  {assessment.operational_impact && (
                    <div>
                      <h4 className="text-xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider mb-1">Operational Impact</h4>
                      <p className="text-xs text-dcu-slate-700 dark:text-dcu-slate-200 leading-relaxed">{assessment.operational_impact}</p>
                    </div>
                  )}
                </div>
                );
              })}
            </div>
          </div>
        );
      })()}
    </div>
  );
}
