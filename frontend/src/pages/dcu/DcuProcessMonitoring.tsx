import { useEffect, useMemo, useRef, useState } from 'react';
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend } from 'recharts';
import { CheckCircle2, AlertTriangle, XCircle, Loader2, Radio, ArrowUp, ArrowDown, Minus, Bot, Info } from 'lucide-react';
import {
  fetchDcuUnits, fetchDcuEntities, fetchDcuParameterConfig, fetchDcuEntityTelemetry, fetchDcuGoldenContext, fetchDcuAlerts,
  fetchDcuParameterPrediction,
  type DcuEntity, type DcuParameterConfig, type DcuTelemetryPoint, type DcuAlert,
  type DcuParameterPredictionResponse, type DcuParameterAssessment,
} from '../../lib/dcuApi';
import { DcuAiModeToggle } from '../../components/DcuAiModeToggle';
import { DcuSelect } from '../../components/DcuSelect';
import { stripUnitPrefix } from '../../lib/dcuFormat';
import { useTheme } from '../../context/ThemeContext';
import { getDcuChartPalette } from '../../lib/chartTheme';
import { LIVE_POLL_INTERVAL_MS, DCU_CONFIDENCE_STYLE as CONFIDENCE_STYLE, DCU_URGENCY_STYLE as URGENCY_STYLE, type Status } from '../../lib/liveBatchConstants';

const HISTORY_MINUTES = 10;

const STATUS_DOT: Record<Status, string> = {
  normal: 'bg-green-500',
  warning: 'bg-dcu-amber-500',
  critical: 'bg-dcu-red-500',
};

const HEADLINE_STYLE: Record<Status, { bg: string; border: string; text: string; label: string; Icon: typeof CheckCircle2 }> = {
  normal: { bg: 'bg-emerald-50 dark:bg-emerald-900/30', border: 'border-emerald-200 dark:border-emerald-800', text: 'text-emerald-800 dark:text-emerald-300', label: 'On Track', Icon: CheckCircle2 },
  warning: { bg: 'bg-dcu-amber-50 dark:bg-dcu-amber-900/30', border: 'border-dcu-amber-200 dark:border-dcu-amber-800', text: 'text-dcu-amber-800 dark:text-dcu-amber-300', label: 'Needs Attention', Icon: AlertTriangle },
  critical: { bg: 'bg-dcu-red-50 dark:bg-dcu-red-900/30', border: 'border-dcu-red-200 dark:border-dcu-red-800', text: 'text-dcu-red-800 dark:text-dcu-red-300', label: 'Deviating', Icon: XCircle },
};

// Same badge/label vocabulary as Pharma's ProcessMonitoring.tsx (app.live.
// llm_agent output) - DCU's dcu_llm_agent mirrors it exactly, so these are
// copies, not a shared import, to keep DCU fully independent of Pharma per
// the project's process-separation rule.
const AGENT_STATUS_BADGE: Record<Status, string> = {
  normal: 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300',
  warning: 'bg-dcu-amber-100 dark:bg-dcu-amber-900/40 text-dcu-amber-800 dark:text-dcu-amber-300',
  critical: 'bg-dcu-red-100 dark:bg-dcu-red-900/40 text-dcu-red-800 dark:text-dcu-red-300',
};

const TRIGGER_LABEL: Record<string, string> = {
  current: 'Active deviation',
  predicted: 'Forecasted deviation',
  both: 'Active + forecasted deviation',
};

export default function DcuProcessMonitoring() {
  const { theme } = useTheme();
  const chart = getDcuChartPalette(theme === 'dark');
  const [units, setUnits] = useState<string[]>([]);
  const [selectedUnitId, setSelectedUnitId] = useState<string | null>(null);
  const [entities, setEntities] = useState<DcuEntity[]>([]);
  const [paramConfig, setParamConfig] = useState<DcuParameterConfig[]>([]);
  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(null);
  const [points, setPoints] = useState<DcuTelemetryPoint[]>([]);
  const [activeParamKey, setActiveParamKey] = useState<string | null>(null);
  const [goldenByElapsed, setGoldenByElapsed] = useState<Record<number, Record<string, number>>>({});
  const [openAlerts, setOpenAlerts] = useState<DcuAlert[]>([]);
  const [overviewByEntity, setOverviewByEntity] = useState<Record<string, DcuTelemetryPoint | undefined>>({});
  const [parameterPrediction, setParameterPrediction] = useState<DcuParameterPredictionResponse | null>(null);
  const [assessments, setAssessments] = useState<DcuParameterAssessment[]>([]);
  const [loading, setLoading] = useState(true);
  const cursorRef = useRef(-1);
  const goldenCursorRef = useRef(-1);
  const recommendedActionRef = useRef<HTMLDivElement>(null);
  const [highlightRecommendedAction, setHighlightRecommendedAction] = useState(false);
  const highlightTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const jumpToRecommendedAction = () => {
    recommendedActionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (highlightTimeoutRef.current) clearTimeout(highlightTimeoutRef.current);
    setHighlightRecommendedAction(true);
    highlightTimeoutRef.current = setTimeout(() => setHighlightRecommendedAction(false), 1500);
  };
  const isDrum = entities.find((e) => e.entity_id === selectedEntityId)?.kind === 'drum';

  // Units + parameter config are fetched once; the unit list drives the
  // page's only dropdown below.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [unitList, cfg] = await Promise.all([fetchDcuUnits(), fetchDcuParameterConfig()]);
        if (cancelled) return;
        setUnits(unitList);
        setSelectedUnitId((prev) => prev ?? unitList[0] ?? null);
        setParamConfig(cfg);
      } catch {
        // POC: initial load failure just leaves the page empty until a manual refresh.
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Re-scopes everything below to whichever unit is selected - entities are
  // re-fetched for just that unit, and the detail selection resets to that
  // unit's first drum (component selection itself only ever happens by
  // clicking a Live Overview card, never via a dropdown).
  useEffect(() => {
    if (!selectedUnitId) return;
    let cancelled = false;
    setEntities([]);
    setOverviewByEntity({});
    fetchDcuEntities(selectedUnitId)
      .then((e) => {
        if (cancelled) return;
        setEntities(e);
        setSelectedEntityId(e.find((entity) => entity.kind === 'drum')?.entity_id ?? e[0]?.entity_id ?? null);
      })
      .catch(() => {
        // next unit switch retries
      });
    return () => { cancelled = true; };
  }, [selectedUnitId]);

  useEffect(() => {
    setPoints([]);
    setActiveParamKey(null);
    setGoldenByElapsed({});
    setParameterPrediction(null);
    setAssessments([]);
    cursorRef.current = -1;
    goldenCursorRef.current = -1;
  }, [selectedEntityId]);

  // Live Overview strip - polls ALL 4 of the selected unit's entities
  // independently of which one is selected below, so it's visible at a
  // glance that all 4 are running simultaneously (not "pick one of several
  // batches"). Clicking a card is the only way to change selectedEntityId.
  useEffect(() => {
    if (entities.length === 0) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const results = await Promise.all(entities.map((e) => fetchDcuEntityTelemetry(e.entity_id)));
        if (cancelled) return;
        const next: Record<string, DcuTelemetryPoint | undefined> = {};
        entities.forEach((e, idx) => { next[e.entity_id] = results[idx].points[results[idx].points.length - 1]; });
        setOverviewByEntity(next);
      } catch {
        // next poll retries
      }
    };
    poll();
    const interval = setInterval(poll, LIVE_POLL_INTERVAL_MS);
    return () => { cancelled = true; clearInterval(interval); };
  }, [entities]);

  useEffect(() => {
    if (!selectedEntityId) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const [response, alerts, prediction] = await Promise.all([
          fetchDcuEntityTelemetry(selectedEntityId, cursorRef.current),
          fetchDcuAlerts('Open'),
          fetchDcuParameterPrediction(selectedEntityId),
        ]);
        if (cancelled) return;
        setOpenAlerts(alerts);
        setParameterPrediction(prediction);
        setAssessments(response.assessments);
        if (response.points.length > 0) {
          const latestElapsed = response.points[response.points.length - 1].elapsed_minutes;
          cursorRef.current = latestElapsed;
          setPoints((prev) => [...prev, ...response.points].slice(-200));
          setActiveParamKey((prev) => prev ?? Object.keys(response.points[0].parameters)[0] ?? null);
          if (isDrum) {
            try {
              // since=goldenCursorRef.current batch-fetches every minute not
              // already held - -1 on first load/entity change backfills the
              // WHOLE history in one call, then each later poll only tops up
              // the few new minutes since the last one (mirrors the
              // telemetry fetch above, so the gold line covers exactly the
              // same elapsed-minute range the blue line does).
              const { points: goldenPoints } = await fetchDcuGoldenContext(selectedEntityId, goldenCursorRef.current);
              if (!cancelled && goldenPoints.length > 0) {
                goldenCursorRef.current = goldenPoints[goldenPoints.length - 1].elapsed_minutes;
                setGoldenByElapsed((prev) => {
                  const next = { ...prev };
                  for (const gp of goldenPoints) next[gp.elapsed_minutes] = gp.parameters;
                  const keys = Object.keys(next).map(Number).sort((a, b) => a - b);
                  while (keys.length > 200) delete next[keys.shift()!];
                  return next;
                });
              }
            } catch {
              // golden overlay is a nice-to-have - skip silently if it fails this poll
            }
          }
        }
      } catch {
        // next poll retries
      }
    };
    poll();
    const interval = setInterval(poll, LIVE_POLL_INTERVAL_MS);
    return () => { cancelled = true; clearInterval(interval); };
  }, [selectedEntityId, isDrum]);

  const availableKeys = useMemo(
    () => (points.length > 0 ? Object.keys(points[points.length - 1].parameters) : []),
    [points],
  );
  const configByKey = useMemo(() => Object.fromEntries(paramConfig.map((c) => [c.key, c])), [paramConfig]);
  const selectedEntity = entities.find((e) => e.entity_id === selectedEntityId);

  const activeAssessment = assessments.find((a) => a.source === 'dcu_parameter' && a.parameter === activeParamKey);
  const faultAssessment = assessments.find((a) => a.source === 'dcu_ml_classifier');
  const assessmentAlertStatus: Status = activeAssessment
    ? (activeAssessment.severity === 'Critical' ? 'critical' : 'warning')
    : 'normal';
  const activeLatestValue = activeParamKey ? points[points.length - 1]?.parameters[activeParamKey] : undefined;
  const activeGolden = activeParamKey ? goldenByElapsed[points[points.length - 1]?.elapsed_minutes]?.[activeParamKey] : undefined;
  const activeDev = activeLatestValue != null && activeGolden != null ? activeLatestValue - activeGolden : null;

  const paramStatus = (key: string): Status => {
    const match = openAlerts.find((a) => a.entity_id === selectedEntityId && a.parameter === key);
    if (!match) return 'normal';
    return match.severity === 'Critical' ? 'critical' : 'warning';
  };

  const overallStatus: Status = useMemo(() => {
    const statuses = availableKeys.map(paramStatus);
    if (statuses.includes('critical')) return 'critical';
    if (statuses.includes('warning')) return 'warning';
    return 'normal';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availableKeys, openAlerts, selectedEntityId]);

  const chartData = useMemo(
    () => points.map((p) => ({
      elapsed_minutes: p.elapsed_minutes,
      value: activeParamKey ? p.parameters[activeParamKey] : undefined,
      golden: activeParamKey ? goldenByElapsed[p.elapsed_minutes]?.[activeParamKey] : undefined,
    })),
    [points, activeParamKey, goldenByElapsed],
  );
  const activeCfg = configByKey[activeParamKey ?? ''];
  const historyRows = useMemo(() => points.slice(-HISTORY_MINUTES).reverse(), [points]);

  if (loading) {
    return (
      <div className="max-w-7xl mx-auto flex flex-col items-center justify-center h-96 gap-3 text-dcu-slate-500 dark:text-dcu-slate-400">
        <Loader2 className="animate-spin" size={28} />
        <p className="text-sm font-medium">Loading DCU entities…</p>
      </div>
    );
  }

  const headline = HEADLINE_STYLE[overallStatus];

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col md:flex-row justify-between md:items-end gap-4">
        <div>
          <h1 className="text-2xl font-bold font-dcuDisplay text-dcu-slate-900 dark:text-dcu-slate-50">Process Monitoring</h1>
          <div className="flex items-center gap-2 mt-1">
            <p className="text-sm text-dcu-slate-500 dark:text-dcu-slate-400">Live telemetry for</p>
            <DcuSelect
              size="sm"
              value={selectedUnitId ?? ''}
              onChange={setSelectedUnitId}
              options={units.map((u) => ({ value: u, label: u }))}
            />
          </div>
          {selectedEntity && (
            <p className="text-sm text-dcu-slate-500 dark:text-dcu-slate-400 flex items-center gap-1.5 flex-wrap">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
              live feed
              {selectedEntity.target_duration_minutes != null ? (
                <span>· {selectedEntity.elapsed_minutes} / {selectedEntity.target_duration_minutes} min</span>
              ) : (
                <span>· {selectedEntity.elapsed_minutes} min (continuous)</span>
              )}
            </p>
          )}
        </div>
        <div className="flex items-end gap-4 shrink-0">
          <DcuAiModeToggle />
        </div>
      </div>

      {/* Live Overview - all 4 entities run continuously, independent of
          which one is selected below. This makes that visible at a glance,
          instead of the entity dropdown looking like "pick a batch." */}
      <div>
        <h2 className="text-xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-widest mb-2 flex items-center gap-1.5">
          <Radio size={12} className="text-emerald-500 dark:text-emerald-400" /> Live Overview — all 4 running now
        </h2>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {entities.map((e) => {
            const reading = overviewByEntity[e.entity_id];
            const readingEntries = reading ? Object.entries(reading.parameters).slice(0, 2) : [];
            return (
              <button
                key={e.entity_id}
                type="button"
                onClick={() => setSelectedEntityId(e.entity_id)}
                className={`text-left bg-white dark:bg-dcu-slate-900 rounded-lg border p-3 transition-all hover:shadow-sm ${
                  e.entity_id === selectedEntityId ? 'border-dcu-steel-400 ring-2 ring-dcu-steel-100' : 'border-dcu-slate-200 dark:border-dcu-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="text-xs font-bold text-dcu-slate-800 dark:text-dcu-slate-100 truncate">{stripUnitPrefix(e.entity_id)}</span>
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                </div>
                <p className="text-2xs font-semibold text-dcu-slate-500 dark:text-dcu-slate-400 capitalize mb-1.5">{e.phase.replace('_', ' ')}</p>
                {readingEntries.map(([key, value]) => (
                  <div key={key} className="flex justify-between text-2xs text-dcu-slate-500 dark:text-dcu-slate-400">
                    <span className="truncate">{configByKey[key]?.label ?? key}</span>
                    <span className="font-semibold text-dcu-slate-800 dark:text-dcu-slate-100 shrink-0">{value.toFixed(1)} {configByKey[key]?.unit}</span>
                  </div>
                ))}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        {availableKeys.length > 0 && (
          <div className={`rounded-dcu-card border p-5 flex items-center gap-4 mb-6 ${headline.bg} ${headline.border}`}>
            <headline.Icon size={32} className={headline.text} />
            <div>
              <div className={`text-lg font-bold ${headline.text}`}>{headline.label}</div>
              <p className={`text-sm ${headline.text} opacity-90`}>
                {selectedEntityId && stripUnitPrefix(selectedEntityId)} — {overallStatus === 'normal' ? 'all parameters within the expected band' : `${openAlerts.filter((a) => a.entity_id === selectedEntityId).length} open alert(s)`}
              </p>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {availableKeys.map((key) => {
            const cfg = configByKey[key];
            const latestValue = points[points.length - 1]?.parameters[key];
            const golden = goldenByElapsed[points[points.length - 1]?.elapsed_minutes]?.[key];
            const dev = latestValue != null && golden != null ? latestValue - golden : null;
            const status = paramStatus(key);
            const isSelected = key === activeParamKey;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setActiveParamKey(key)}
                className={`w-full text-left bg-white dark:bg-dcu-slate-900 rounded-lg shadow-sm border p-5 relative overflow-hidden transition-all hover:shadow-md ${
                  isSelected ? 'border-dcu-steel-400 ring-2 ring-dcu-steel-100' : 'border-dcu-slate-200 dark:border-dcu-slate-700 hover:border-dcu-steel-200 hover:dark:border-dcu-steel-800'
                }`}
              >
                <div className="flex justify-between items-start mb-1 gap-2 min-w-0">
                  <span className="text-sm font-medium text-dcu-slate-500 dark:text-dcu-slate-400 truncate">{cfg?.label ?? key}</span>
                  <span className={`w-3 h-3 rounded-full shrink-0 ${STATUS_DOT[status]}`}></span>
                </div>
                <span className="text-2xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider">{cfg?.source_type ?? ''}</span>
                <div className="text-2xl font-bold text-dcu-slate-900 dark:text-dcu-slate-50">{latestValue != null ? latestValue.toFixed(2) : '—'} {cfg?.unit}</div>
                {isDrum ? (
                  <div className="mt-2 text-sm text-dcu-slate-500 dark:text-dcu-slate-400 flex justify-between">
                    <span>Golden Cycle: {golden != null ? golden.toFixed(2) : '—'}</span>
                    {dev != null && (
                      <span className={`font-medium ${dev > 0 ? 'text-dcu-red-600 dark:text-dcu-red-400' : dev < 0 ? 'text-dcu-steel-600 dark:text-dcu-steel-400' : 'text-dcu-slate-600 dark:text-dcu-slate-400'}`}>
                        Dev: {dev > 0 ? '+' : ''}{dev.toFixed(2)}
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="mt-2 text-sm text-dcu-slate-400 dark:text-dcu-slate-500">Continuous reading — no cycle reference</div>
                )}
                {(() => {
                  const predicted = parameterPrediction?.parameters?.[key];
                  if (predicted == null) {
                    return (
                      <div className="mt-3 pt-3 border-t border-dcu-slate-100 dark:border-dcu-slate-800">
                        <span className="text-2xs text-dcu-slate-400 dark:text-dcu-slate-500 italic">
                          {parameterPrediction?.available === false
                            ? 'Forecast available once 30 min of history exist'
                            : 'Loading forecast…'}
                        </span>
                      </div>
                    );
                  }
                  const Arrow = latestValue == null || predicted === latestValue ? Minus : predicted > latestValue ? ArrowUp : ArrowDown;
                  const arrowColor = latestValue == null || predicted === latestValue ? 'text-dcu-slate-400 dark:text-dcu-slate-500' : predicted > latestValue ? 'text-dcu-red-500' : 'text-dcu-steel-500';
                  return (
                    <div className="mt-3 pt-3 border-t border-dcu-slate-100 dark:border-dcu-slate-800 flex items-center justify-between gap-2">
                      <span className="text-2xs text-dcu-slate-500 dark:text-dcu-slate-400 font-medium flex items-center gap-1 shrink-0">
                        <Arrow size={12} className={arrowColor} />
                        Predicted (30 min)
                      </span>
                      <span className="text-sm font-bold text-dcu-slate-800 dark:text-dcu-slate-100 shrink-0">{predicted.toFixed(2)} {cfg?.unit}</span>
                    </div>
                  );
                })()}
              </button>
            );
          })}
        </div>

        {activeParamKey && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 mt-6">
            <div className="lg:col-span-2 space-y-6">
              <div className="bg-white dark:bg-dcu-slate-900 rounded-lg shadow-sm border border-dcu-slate-200 dark:border-dcu-slate-700 p-6 flex flex-col">
                <div className="flex justify-between items-center mb-2">
                  <h2 className="text-lg font-semibold text-dcu-slate-800 dark:text-dcu-slate-100">Parameter Trend Comparison</h2>
                  <span className="bg-dcu-steel-50 dark:bg-dcu-steel-900/30 text-dcu-steel-700 dark:text-dcu-steel-400 text-xs font-semibold px-2.5 py-1 rounded-md border border-dcu-steel-100 dark:border-dcu-steel-800">
                    {activeCfg?.label ?? activeParamKey}
                  </span>
                </div>
                <p className="text-xs text-dcu-slate-400 dark:text-dcu-slate-500 mb-4">
                  {isDrum ? 'The dashed gold line is the Golden Cycle (no-fault) reference at this same elapsed time.' : 'Continuous reading — no Golden Cycle reference for this entity.'}
                </p>
                <div className="h-80 w-full relative">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={chartData} margin={{ top: 5, right: 10, left: -20, bottom: 5 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={chart.grid} />
                      <XAxis dataKey="elapsed_minutes" stroke={chart.axis} fontSize={12} tickMargin={10} minTickGap={20} label={{ value: 'Elapsed minutes', position: 'insideBottom', offset: -3, fontSize: 11 }} />
                      <YAxis stroke={chart.axis} fontSize={12} tickFormatter={(val) => (typeof val === 'number' ? val.toFixed(1) : val)} />
                      <Tooltip contentStyle={{ borderRadius: '8px', backgroundColor: chart.tooltipBg, border: `1px solid ${chart.tooltipBorder}`, color: chart.tooltipText, boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }} labelStyle={{ color: chart.tooltipText }} />
                      <Legend verticalAlign="top" height={36} wrapperStyle={{ fontSize: '12px', paddingBottom: '10px', color: chart.legendText }} />
                      <Line type="monotone" dataKey="value" name={`Current ${activeCfg?.label ?? ''}`} stroke={chart.primary} strokeWidth={2.5} dot={false} activeDot={{ r: 6 }} />
                      {isDrum && (
                        <Line type="monotone" dataKey="golden" name={`Golden Cycle ${activeCfg?.label ?? ''}`} stroke={chart.reference} strokeWidth={2} strokeDasharray="5 5" dot={false} />
                      )}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {paramConfig.length > 0 && historyRows.length > 0 && (
                <div className="bg-white dark:bg-dcu-slate-900 rounded-lg shadow-sm border border-dcu-slate-200 dark:border-dcu-slate-700 p-4">
                  <h2 className="text-sm font-semibold text-dcu-slate-800 dark:text-dcu-slate-100 mb-3">
                    History <span className="text-xs font-normal text-dcu-slate-400 dark:text-dcu-slate-500">(last {HISTORY_MINUTES} readings)</span>
                  </h2>
                  <div className="overflow-y-auto max-h-72">
                    <table className="w-full text-xs border-collapse">
                      <thead>
                        <tr className="text-dcu-slate-400 dark:text-dcu-slate-500 text-2xs uppercase tracking-wide">
                          <th className="text-left font-semibold px-1.5 py-1">Min</th>
                          {availableKeys.map((key) => (
                            <th key={key} className="text-right font-semibold px-1.5 py-1">{configByKey[key]?.label ?? key}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {historyRows.map((row, idx) => (
                          <tr key={row.elapsed_minutes} className={idx === 0 ? 'bg-dcu-steel-50 dark:bg-dcu-steel-900/30' : ''}>
                            <td className={`px-1.5 py-1 font-medium ${idx === 0 ? 'text-dcu-steel-700 dark:text-dcu-steel-400' : 'text-dcu-slate-500 dark:text-dcu-slate-400'}`}>{row.elapsed_minutes}</td>
                            {availableKeys.map((key) => (
                              <td key={key} className="px-1.5 py-1 text-right text-dcu-slate-700 dark:text-dcu-slate-200">
                                {row.parameters[key] != null ? row.parameters[key].toFixed(2) : '—'}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-6">
              {activeAssessment ? (
              <div className="bg-dcu-steel-50/50 dark:bg-dcu-steel-900/30 rounded-lg shadow-sm border border-dcu-steel-100 dark:border-dcu-steel-800 p-6 h-fit">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-lg font-semibold text-dcu-slate-900 dark:text-dcu-slate-50 flex items-center gap-2">
                    <Bot className="text-dcu-steel-600 dark:text-dcu-steel-400" /> Agent Assessment
                  </h2>
                  <span className={`px-2.5 py-1 rounded-full text-xs font-bold uppercase tracking-wide ${AGENT_STATUS_BADGE[assessmentAlertStatus]}`}>
                    {assessmentAlertStatus}
                  </span>
                </div>

                {activeAssessment.trigger_type && (
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    <span className="text-2xs font-bold text-dcu-steel-600 dark:text-dcu-steel-400 uppercase tracking-wider bg-dcu-steel-50 dark:bg-dcu-steel-900/30 border border-dcu-steel-100 dark:border-dcu-steel-800 rounded px-2 py-1 inline-block">
                      {TRIGGER_LABEL[activeAssessment.trigger_type] ?? activeAssessment.trigger_type}
                    </span>
                    {/* Same honesty signal as Pharma - which path actually
                        produced the text below (app.dcu.ai_mode /
                        dcu_llm_agent), not a guess. */}
                    {activeAssessment.reasoning_source && (
                      <span
                        title={activeAssessment.reasoning_source === 'llm'
                          ? 'This explanation was generated by the real AI agent (Azure OpenAI).'
                          : 'This explanation is a deterministic template, not AI-generated.'}
                        className={`text-2xs font-bold uppercase tracking-wider rounded px-2 py-1 inline-flex items-center gap-1 border ${
                          activeAssessment.reasoning_source === 'llm'
                            ? 'text-dcu-steel-700 dark:text-dcu-steel-400 bg-dcu-steel-50 dark:bg-dcu-steel-900/30 border-dcu-steel-100 dark:border-dcu-steel-800'
                            : 'text-dcu-slate-500 dark:text-dcu-slate-400 bg-dcu-slate-100 dark:bg-dcu-slate-800 border-dcu-slate-200 dark:border-dcu-slate-700'
                        }`}
                      >
                        {activeAssessment.reasoning_source === 'llm' ? <Bot size={11} /> : <Info size={11} />}
                        {activeAssessment.reasoning_source === 'llm' ? 'AI Generated' : 'Static Template'}
                      </span>
                    )}
                  </div>
                )}

                {activeAssessment.urgency && (
                  <div className="mb-4">
                    <div className="text-xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider mb-1">Urgency</div>
                    <button
                      type="button"
                      onClick={jumpToRecommendedAction}
                      title="Jump to Recommended Action"
                      className={`px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wide cursor-pointer hover:opacity-90 transition-opacity ${URGENCY_STYLE[activeAssessment.urgency] ?? 'bg-dcu-slate-100 dark:bg-dcu-slate-800 text-dcu-slate-600 dark:text-dcu-slate-400'}`}
                    >
                      {activeAssessment.urgency}
                    </button>
                  </div>
                )}

                <div className="mb-4 pt-4 border-t border-dcu-steel-100 dark:border-dcu-steel-800">
                  <div className="text-xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider mb-1">Current Deviation</div>
                  <p className="text-sm text-dcu-slate-700 dark:text-dcu-slate-200 leading-relaxed">{activeAssessment.observation}</p>
                </div>

                <div className="mb-4 pt-4 border-t border-dcu-steel-100 dark:border-dcu-steel-800">
                  <div className="text-xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider mb-1">Predicted Deviation</div>
                  {activeAssessment.predicted_observation ? (
                    <>
                      <p className="text-sm text-dcu-slate-700 dark:text-dcu-slate-200 leading-relaxed">{activeAssessment.predicted_observation}</p>
                      {activeAssessment.time_to_breach_minutes != null && (
                        <p className="text-xs text-dcu-amber-700 dark:text-dcu-amber-400 font-semibold mt-1.5">
                          Estimated time to breach: ~{activeAssessment.time_to_breach_minutes} min
                        </p>
                      )}
                    </>
                  ) : (
                    <p className="text-sm text-dcu-slate-400 dark:text-dcu-slate-500 italic">No 30-min forecast deviation for this parameter.</p>
                  )}
                  {activeAssessment.operational_impact && (
                    <p className="text-sm text-dcu-slate-600 dark:text-dcu-slate-400 leading-relaxed mt-2 italic">{activeAssessment.operational_impact}</p>
                  )}
                </div>

                {activeAssessment.recommended_action && (
                  <div
                    ref={recommendedActionRef}
                    className={`mb-4 pt-4 border-t border-dcu-steel-100 dark:border-dcu-steel-800 rounded-lg transition-shadow duration-300 ${
                      highlightRecommendedAction ? '-mx-2 px-2 ring-2 ring-dcu-steel-300' : ''
                    }`}
                  >
                    <div className="text-xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider mb-1">Recommended Action</div>
                    <p className="text-sm text-dcu-slate-800 dark:text-dcu-slate-100 font-medium leading-relaxed whitespace-pre-line">{activeAssessment.recommended_action}</p>
                  </div>
                )}

                {activeAssessment.likely_root_cause && (
                  <div className="mb-4 pt-4 border-t border-dcu-steel-100 dark:border-dcu-steel-800">
                    <div className="text-xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider mb-1">Likely Root Cause</div>
                    <p className="text-sm text-dcu-slate-700 dark:text-dcu-slate-200 leading-relaxed">{activeAssessment.likely_root_cause}</p>
                  </div>
                )}

                {activeAssessment.confidence && (
                  <div className="pt-4 border-t border-dcu-steel-100 dark:border-dcu-steel-800 flex items-center justify-between text-xs">
                    <span className="font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider">Confidence</span>
                    <span className={`font-bold ${CONFIDENCE_STYLE[activeAssessment.confidence] ?? 'text-dcu-slate-500 dark:text-dcu-slate-400'}`}>{activeAssessment.confidence}</span>
                  </div>
                )}

                {faultAssessment && (
                  <div className="mt-4 pt-4 border-t border-dcu-steel-100 dark:border-dcu-steel-800">
                    <div className="text-xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider mb-1 flex items-center gap-1.5">
                      <AlertTriangle size={12} className="text-dcu-amber-600 dark:text-dcu-amber-400" /> ML Fault Classification Alert
                    </div>
                    <p className="text-sm text-dcu-slate-700 dark:text-dcu-slate-200 leading-relaxed">{faultAssessment.observation}</p>
                  </div>
                )}
              </div>
              ) : (
                <div className="bg-dcu-steel-50/50 dark:bg-dcu-steel-900/30 rounded-lg shadow-sm border border-dcu-steel-100 dark:border-dcu-steel-800 p-6 h-fit">
                  <h2 className="text-lg font-semibold text-dcu-slate-900 dark:text-dcu-slate-50 flex items-center gap-2 mb-4">
                    <Info className="text-dcu-steel-600 dark:text-dcu-steel-400" /> What This Means
                  </h2>
                  <div className="p-4 rounded-dcu-card border bg-white dark:bg-dcu-slate-900 border-dcu-slate-200 dark:border-dcu-slate-700 text-dcu-slate-700 dark:text-dcu-slate-200">
                    <p className="text-sm leading-relaxed font-medium">
                      {isDrum
                        ? `${activeCfg?.label ?? activeParamKey} is running close to the Golden Cycle reference${
                            activeDev != null ? ` (${activeDev > 0 ? '+' : ''}${activeDev.toFixed(2)} ${activeCfg?.unit ?? ''} off)` : ''
                          } at this point in the cycle.`
                        : `${activeCfg?.label ?? activeParamKey} is a continuous reading with no Golden Cycle reference for this entity.`}
                    </p>
                  </div>
                  {faultAssessment && (
                    <div className="mt-4 pt-4 border-t border-dcu-steel-100 dark:border-dcu-steel-800">
                      <div className="text-xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider mb-1 flex items-center gap-1.5">
                        <AlertTriangle size={12} className="text-dcu-amber-600 dark:text-dcu-amber-400" /> ML Fault Classification Alert
                      </div>
                      <p className="text-sm text-dcu-slate-700 dark:text-dcu-slate-200 leading-relaxed">{faultAssessment.observation}</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
