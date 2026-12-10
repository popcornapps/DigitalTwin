import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Sparkles, CheckCircle2 } from 'lucide-react';
import { DcuAiModeToggle } from '../../components/DcuAiModeToggle';
import { stripUnitPrefix } from '../../lib/dcuFormat';
import {
  fetchDcuKpis, fetchDcuUnits, fetchDcuKpiPrediction, fetchDcuGoldenCycle,
  type DcuKpisResponse, type DcuKpiPredictionResponse, type DcuKpiAssessment, type DcuKpiSnapshot,
} from '../../lib/dcuApi';
import { LIVE_POLL_INTERVAL_MS, URGENCY_STYLE } from '../../lib/liveBatchConstants';

// Standalone KPI view reachable by all 3 personas (unlike the same cards
// embedded in DcuManagerDashboard, which only Operations Manager sees) -
// reuses the exact fetch/definition/modal pattern, just as its own page.

const CONFIDENCE_BADGE: Record<string, string> = {
  Low: 'bg-gray-100 text-gray-500',
  Medium: 'bg-amber-50 text-amber-700',
  High: 'bg-emerald-50 text-emerald-700',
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
      <div className="flex flex-col md:flex-row justify-between md:items-end gap-4 border-b border-gray-200 pb-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">DCU KPIs</h1>
          <div className="flex items-center gap-2 mt-1">
            <p className="text-sm text-gray-500">KPIs for</p>
            <select
              value={selectedUnitId ?? ''}
              onChange={(e) => setSelectedUnitId(e.target.value)}
              className="bg-gray-50 border border-gray-200 text-sm text-gray-700 rounded font-medium px-2 py-0.5 focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
            >
              {units.map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </div>
          <p className="text-xs text-gray-400 mt-1">
            Predicted final-cycle KPIs for the selected DCU, recomputed continuously in the background — illustrative simulated data
          </p>
        </div>
        <DcuAiModeToggle />
      </div>

      {byDrum && Object.keys(byDrum).length > 0 && (
        <div>
          <h2 className="text-xs font-bold text-gray-400 uppercase tracking-widest mb-3 flex items-center gap-1.5">
            <Sparkles size={12} className="text-indigo-400" /> {selectedUnitId ?? 'Unit'} — Predicted Final KPIs (Current Cycle)
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {PREDICTION_CARDS.map(({ kpiId, label, key, unit, higherIsBetter }) => {
              const goldenValue = goldenKpis?.[key] ?? null;
              return (
                <div key={kpiId} className="bg-white rounded-xl border border-gray-200 shadow-sm p-4">
                  <h3 className="text-sm font-bold text-gray-800 mb-3">{label}</h3>
                  <div className="space-y-2.5">
                    {Object.keys(byDrum).map((drumId) => {
                      const prediction = kpiPredictions[drumId];
                      const k = prediction?.kpis;
                      if (!k) {
                        return (
                          <div key={drumId} className="flex items-center justify-between gap-2 text-2xs text-gray-400 italic">
                            <span className="font-bold uppercase tracking-wide not-italic text-gray-500">{stripUnitPrefix(drumId)}</span>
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
                        <div key={drumId} className="flex items-center justify-between gap-3 pb-2.5 border-b border-gray-50 last:border-0 last:pb-0">
                          <span className="text-2xs font-bold text-gray-500 uppercase tracking-wide shrink-0">{stripUnitPrefix(drumId)}</span>
                          <div className="text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              <span className="text-2xs text-gray-400">Predicted</span>
                              <span className="text-sm font-bold text-gray-900">{value.predicted.toFixed(1)}{unit}</span>
                              <span className={`px-1.5 py-0.5 rounded text-2xs font-semibold ${CONFIDENCE_BADGE[value.confidence]}`}>{value.confidence}</span>
                            </div>
                            {goldenValue != null && (
                              <p className={`text-2xs mt-0.5 ${
                                severity === 'critical' ? 'text-red-600 font-semibold' : severity === 'warning' ? 'text-amber-600 font-semibold' : 'text-gray-400'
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

            <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4">
              <h3 className="text-sm font-bold text-gray-800 mb-3">Coke Quality</h3>
              <div className="space-y-2.5">
                {Object.keys(byDrum).map((drumId) => {
                  const k = kpiPredictions[drumId]?.kpis;
                  if (!k) return (
                    <div key={drumId} className="text-2xs text-gray-400 italic">
                      <span className="font-bold uppercase tracking-wide not-italic text-gray-500 mr-1.5">{stripUnitPrefix(drumId)}</span>
                      Loading forecast…
                    </div>
                  );
                  return (
                    <div key={drumId} className="flex items-center justify-between gap-3 pb-2.5 border-b border-gray-50 last:border-0 last:pb-0">
                      <span className="text-2xs font-bold text-gray-500 uppercase tracking-wide shrink-0">{stripUnitPrefix(drumId)}</span>
                      <div className="text-right">
                        <span className={`text-sm font-bold flex items-center justify-end gap-1 ${k.quality.off_spec_predicted ? 'text-rose-600' : 'text-emerald-600'}`}>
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
          <p className="text-2xs text-gray-400 mt-2">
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
            <h2 className="text-xs font-bold text-gray-400 uppercase tracking-widest mb-3 flex items-center gap-1.5">
              <AlertTriangle size={12} className="text-rose-400" /> Active KPI Alerts &amp; Reasoning
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {flagged.map(({ drumId, label, assessment }) => {
                const cardKey = `${drumId}-${label}`;
                return (
                <div key={cardKey} className="bg-white rounded-xl border border-gray-200 p-5 space-y-4">
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-sm font-bold text-gray-900">{stripUnitPrefix(drumId)} — {label} Investigation</h3>
                        {/* Same honesty signal as Pharma's Final Outcome
                            Investigation card - which path actually produced
                            the text below (app.dcu.ai_mode / dcu_llm_agent). */}
                        <span className={`px-2 py-0.5 rounded-full text-2xs font-bold ${
                          assessment.reasoning_source === 'llm' ? 'bg-indigo-600 text-white' : 'bg-gray-200 text-gray-600'
                        }`}>
                          {assessment.reasoning_source === 'llm' ? 'AI Generated' : 'Static Template'}
                        </span>
                      </div>
                      <p className="text-xs text-gray-800 mt-1.5 font-medium leading-relaxed">{assessment.observation}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {assessment.urgency && (
                        <button
                          type="button"
                          onClick={() => jumpToRecommendedAction(cardKey)}
                          title="Jump to Recommended Action"
                          className={`px-2.5 py-1 rounded-full text-2xs font-bold cursor-pointer hover:opacity-90 transition-opacity ${URGENCY_STYLE[assessment.urgency] ?? 'bg-gray-100 text-gray-600'}`}
                        >
                          {assessment.urgency}
                        </button>
                      )}
                      <span className={`px-2.5 py-1 rounded-full text-2xs font-bold ${
                        assessment.severity === 'Critical' ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800'
                      }`}>
                        {assessment.severity}
                      </span>
                    </div>
                  </div>

                  {assessment.likely_root_cause && (
                    <div>
                      <h4 className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-1">Likely Root Cause</h4>
                      <p className="text-xs text-gray-700 leading-relaxed">{assessment.likely_root_cause}</p>
                    </div>
                  )}

                  {assessment.recommended_action && (
                    <div
                      ref={(el) => { actionRefs.current[cardKey] = el; }}
                      className={`bg-indigo-50 border rounded-lg p-3 transition-shadow duration-300 ${
                        highlightedActionKey === cardKey ? 'border-indigo-400 ring-2 ring-indigo-300' : 'border-indigo-100'
                      }`}
                    >
                      <h4 className="text-2xs font-bold text-indigo-700 uppercase tracking-wider mb-1">Recommended Action</h4>
                      <p className="text-xs text-indigo-900 leading-relaxed">{assessment.recommended_action}</p>
                    </div>
                  )}

                  {assessment.operational_impact && (
                    <div>
                      <h4 className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-1">Operational Impact</h4>
                      <p className="text-xs text-gray-700 leading-relaxed">{assessment.operational_impact}</p>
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
