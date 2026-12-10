// Plant-wide operator view - EVERY DCU unit shown together, no single-unit
// drill-down selector (that's what Process Monitoring and KPIs are for).
// Mirrors Process Monitoring's "Live Overview" card pattern (DcuProcessMonitoring.tsx)
// but across ALL units at once, plus an aggregated open-alerts feed spanning
// every unit - this is the "walk into the control room and see everything
// running" view, not a per-drum deep-dive.
import { useEffect, useMemo, useState } from 'react';
import { Activity, AlertTriangle, Factory, Radio, ShieldAlert } from 'lucide-react';
import { DashboardHeader, KPICard } from '../../dashboards/DashboardShared';
import {
  fetchDcuEntities, fetchDcuParameterConfig, fetchDcuEntityTelemetry, fetchDcuAlerts,
  type DcuEntity, type DcuParameterConfig, type DcuAlert, type DcuTelemetryPoint,
} from '../../../lib/dcuApi';
import { stripUnitPrefix } from '../../../lib/dcuFormat';
import { LIVE_POLL_INTERVAL_MS } from '../../../lib/liveBatchConstants';

const STATUS_DOT: Record<string, string> = {
  normal: 'bg-green-500', warning: 'bg-dcu-amber-500', critical: 'bg-dcu-red-500',
};

export default function DcuOperatorDashboard() {
  const [entities, setEntities] = useState<DcuEntity[]>([]);
  const [paramConfig, setParamConfig] = useState<DcuParameterConfig[]>([]);
  const [latestByEntity, setLatestByEntity] = useState<Record<string, DcuTelemetryPoint | undefined>>({});
  const [openAlerts, setOpenAlerts] = useState<DcuAlert[]>([]);

  useEffect(() => {
    fetchDcuParameterConfig().then(setParamConfig).catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      try {
        const [e, alerts] = await Promise.all([fetchDcuEntities(), fetchDcuAlerts('Open')]);
        if (cancelled) return;
        setEntities(e);
        setOpenAlerts(alerts);
        const latestResults = await Promise.all(e.map((entity) => fetchDcuEntityTelemetry(entity.entity_id)));
        if (cancelled) return;
        const next: Record<string, DcuTelemetryPoint | undefined> = {};
        e.forEach((entity, idx) => { next[entity.entity_id] = latestResults[idx].points[latestResults[idx].points.length - 1]; });
        setLatestByEntity(next);
      } catch {
        // next poll retries
      }
    };
    poll();
    const interval = setInterval(poll, LIVE_POLL_INTERVAL_MS);
    return () => { cancelled = true; clearInterval(interval); };
  }, []);

  const configByKey = useMemo(() => Object.fromEntries(paramConfig.map((c) => [c.key, c])), [paramConfig]);

  const unitIds = useMemo(
    () => Array.from(new Set(entities.map((e) => e.unit_id).filter((u): u is string => !!u))).sort(),
    [entities],
  );
  const entitiesByUnit = useMemo(() => {
    const groups: Record<string, DcuEntity[]> = {};
    for (const e of entities) {
      if (!e.unit_id) continue;
      (groups[e.unit_id] ??= []).push(e);
    }
    return groups;
  }, [entities]);

  const alertStatus = (entityId: string): 'normal' | 'warning' | 'critical' => {
    const match = openAlerts.filter((a) => a.entity_id === entityId);
    if (match.length === 0) return 'normal';
    return match.some((a) => a.severity === 'Critical') ? 'critical' : 'warning';
  };

  const drumsFilling = entities.filter((e) => e.kind === 'drum' && e.phase === 'filling').length;
  const drumsTotal = entities.filter((e) => e.kind === 'drum').length;
  const criticalOpenCount = openAlerts.filter((a) => a.severity === 'Critical').length;

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <DashboardHeader
        theme="dcu"
        persona="Panel/Process Operator"
        title="Plant Operations"
        subtitle="Every DCU unit running right now, across the whole plant — illustrative simulated data"
      />

      {/* 1. Plant-wide KPI Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
        <KPICard theme="dcu" title="DCU Units Running" value={String(unitIds.length)} trend="flat" trendValue="Live" desc="Independent coker trains" icon={<Factory />} color="text-dcu-steel-600 dark:text-dcu-steel-400" bg="bg-dcu-steel-50 dark:bg-dcu-steel-900/30" />
        <KPICard theme="dcu" title="Drums Filling" value={`${drumsFilling} / ${drumsTotal}`} trend="flat" trendValue="Normal" desc="Across every unit" icon={<Activity />} color="text-emerald-600 dark:text-emerald-400" bg="bg-emerald-50 dark:bg-emerald-900/30" />
        <KPICard theme="dcu" title="Open Alerts" value={String(openAlerts.length)} trend="flat" trendValue={openAlerts.length > 0 ? 'Needs Review' : 'Clear'} desc="Plant-wide" icon={<ShieldAlert />} color="text-dcu-amber-600 dark:text-dcu-amber-400" bg="bg-dcu-amber-50 dark:bg-dcu-amber-900/30" />
        <KPICard theme="dcu" title="Critical Open" value={String(criticalOpenCount)} trend="flat" trendValue={criticalOpenCount > 0 ? 'Critical' : 'Normal'} desc="Immediate attention" icon={<AlertTriangle />} color={criticalOpenCount > 0 ? 'text-dcu-red-600 dark:text-dcu-red-400' : 'text-dcu-slate-500 dark:text-dcu-slate-400'} bg={criticalOpenCount > 0 ? 'bg-dcu-red-50 dark:bg-dcu-red-900/30' : 'bg-dcu-slate-50 dark:bg-dcu-slate-800'} />
      </div>

      {/* 2. Per-unit live overview grid */}
      <div>
        <h2 className="text-xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-widest mb-3 flex items-center gap-1.5">
          <Radio size={12} className="text-emerald-500 dark:text-emerald-400" /> All DCU Units — Live
        </h2>
        <div className="space-y-4">
          {unitIds.map((unitId) => (
            <div key={unitId} className="bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-200 dark:border-dcu-slate-700 shadow-sm p-4">
              <h3 className="text-sm font-bold text-dcu-slate-800 dark:text-dcu-slate-100 mb-3">{unitId}</h3>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {entitiesByUnit[unitId]?.map((e) => {
                  const reading = latestByEntity[e.entity_id];
                  const readingEntries = reading ? Object.entries(reading.parameters).slice(0, 2) : [];
                  const status = alertStatus(e.entity_id);
                  return (
                    <div key={e.entity_id} className="bg-dcu-slate-50/60 dark:bg-dcu-slate-800 rounded-lg border border-dcu-slate-100 dark:border-dcu-slate-800 p-3">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className="text-xs font-bold text-dcu-slate-800 dark:text-dcu-slate-100 truncate">{stripUnitPrefix(e.entity_id)}</span>
                        <span className={`w-2 h-2 rounded-full shrink-0 ${STATUS_DOT[status]}`} />
                      </div>
                      <p className="text-2xs font-semibold text-dcu-slate-500 dark:text-dcu-slate-400 capitalize mb-1.5">{e.phase.replace('_', ' ')}</p>
                      {readingEntries.map(([key, value]) => (
                        <div key={key} className="flex justify-between text-2xs text-dcu-slate-500 dark:text-dcu-slate-400">
                          <span className="truncate">{configByKey[key]?.label ?? key}</span>
                          <span className="font-semibold text-dcu-slate-800 dark:text-dcu-slate-100 shrink-0">{value.toFixed(1)} {configByKey[key]?.unit}</span>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
          {unitIds.length === 0 && (
            <p className="text-sm text-dcu-slate-400 dark:text-dcu-slate-500 text-center py-8">No DCU units found.</p>
          )}
        </div>
      </div>

      {/* 3. Plant-wide open alerts feed */}
      <div className="bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-200 dark:border-dcu-slate-700 shadow-sm p-6">
        <h2 className="text-sm font-bold text-dcu-slate-800 dark:text-dcu-slate-100 uppercase tracking-widest mb-4 flex items-center gap-2">
          <ShieldAlert className="text-dcu-amber-500 dark:text-dcu-amber-400 h-5 w-5" /> Open Alerts — All Units
        </h2>
        {openAlerts.length === 0 ? (
          <p className="text-sm text-dcu-slate-400 dark:text-dcu-slate-500 text-center py-6">No open alerts right now — every unit is within its expected band.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {openAlerts.slice(0, 12).map((a) => (
              <div key={a.alert_id} className={`p-3 rounded-lg border flex items-start justify-between gap-2 ${
                a.severity === 'Critical' ? 'bg-dcu-red-50 dark:bg-dcu-red-900/30 border-dcu-red-200 dark:border-dcu-red-800' : 'bg-dcu-amber-50 dark:bg-dcu-amber-900/30 border-dcu-amber-200 dark:border-dcu-amber-800'
              }`}>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 mb-1">
                    <span className="text-2xs font-bold text-dcu-steel-700 dark:text-dcu-steel-400 bg-dcu-steel-100 dark:bg-dcu-steel-900/40 px-1.5 py-0.5 rounded shrink-0">{a.unit_id ?? '—'}</span>
                    <span className="text-xs font-bold text-dcu-slate-800 dark:text-dcu-slate-100 truncate">{stripUnitPrefix(a.entity_id)} · {a.parameter}</span>
                  </div>
                  <p className="text-2xs text-dcu-slate-600 dark:text-dcu-slate-400 truncate">{a.observation}</p>
                </div>
                <span className={`text-2xs font-bold uppercase px-1.5 py-0.5 rounded shrink-0 ${a.severity === 'Critical' ? 'bg-dcu-red-200 text-dcu-red-800 dark:text-dcu-red-300' : 'bg-dcu-amber-200 text-dcu-amber-800 dark:text-dcu-amber-300'}`}>
                  {a.severity}
                </span>
              </div>
            ))}
          </div>
        )}
        {openAlerts.length > 12 && (
          <p className="text-2xs text-dcu-slate-400 dark:text-dcu-slate-500 mt-3">Showing 12 of {openAlerts.length} open alerts — see the Alert Inbox for the full, filterable list.</p>
        )}
      </div>
    </div>
  );
}
