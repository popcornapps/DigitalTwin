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
  normal: 'bg-green-500', warning: 'bg-yellow-500', critical: 'bg-red-500',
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
        persona="Panel/Process Operator"
        title="Plant Operations"
        subtitle="Every DCU unit running right now, across the whole plant — illustrative simulated data"
      />

      {/* 1. Plant-wide KPI Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
        <KPICard title="DCU Units Running" value={String(unitIds.length)} trend="flat" trendValue="Live" desc="Independent coker trains" icon={<Factory />} color="text-blue-600" bg="bg-blue-50" />
        <KPICard title="Drums Filling" value={`${drumsFilling} / ${drumsTotal}`} trend="flat" trendValue="Normal" desc="Across every unit" icon={<Activity />} color="text-emerald-600" bg="bg-emerald-50" />
        <KPICard title="Open Alerts" value={String(openAlerts.length)} trend="flat" trendValue={openAlerts.length > 0 ? 'Needs Review' : 'Clear'} desc="Plant-wide" icon={<ShieldAlert />} color="text-amber-600" bg="bg-amber-50" />
        <KPICard title="Critical Open" value={String(criticalOpenCount)} trend="flat" trendValue={criticalOpenCount > 0 ? 'Critical' : 'Normal'} desc="Immediate attention" icon={<AlertTriangle />} color={criticalOpenCount > 0 ? 'text-rose-600' : 'text-gray-500'} bg={criticalOpenCount > 0 ? 'bg-rose-50' : 'bg-gray-50'} />
      </div>

      {/* 2. Per-unit live overview grid */}
      <div>
        <h2 className="text-xs font-bold text-gray-400 uppercase tracking-widest mb-3 flex items-center gap-1.5">
          <Radio size={12} className="text-emerald-500" /> All DCU Units — Live
        </h2>
        <div className="space-y-4">
          {unitIds.map((unitId) => (
            <div key={unitId} className="bg-white rounded-xl border border-gray-200 shadow-sm p-4">
              <h3 className="text-sm font-bold text-gray-800 mb-3">{unitId}</h3>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {entitiesByUnit[unitId]?.map((e) => {
                  const reading = latestByEntity[e.entity_id];
                  const readingEntries = reading ? Object.entries(reading.parameters).slice(0, 2) : [];
                  const status = alertStatus(e.entity_id);
                  return (
                    <div key={e.entity_id} className="bg-gray-50/60 rounded-lg border border-gray-100 p-3">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className="text-xs font-bold text-gray-800 truncate">{stripUnitPrefix(e.entity_id)}</span>
                        <span className={`w-2 h-2 rounded-full shrink-0 ${STATUS_DOT[status]}`} />
                      </div>
                      <p className="text-2xs font-semibold text-gray-500 capitalize mb-1.5">{e.phase.replace('_', ' ')}</p>
                      {readingEntries.map(([key, value]) => (
                        <div key={key} className="flex justify-between text-2xs text-gray-500">
                          <span className="truncate">{configByKey[key]?.label ?? key}</span>
                          <span className="font-semibold text-gray-800 shrink-0">{value.toFixed(1)} {configByKey[key]?.unit}</span>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
          {unitIds.length === 0 && (
            <p className="text-sm text-gray-400 text-center py-8">No DCU units found.</p>
          )}
        </div>
      </div>

      {/* 3. Plant-wide open alerts feed */}
      <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-6">
        <h2 className="text-sm font-bold text-gray-800 uppercase tracking-widest mb-4 flex items-center gap-2">
          <ShieldAlert className="text-amber-500 h-5 w-5" /> Open Alerts — All Units
        </h2>
        {openAlerts.length === 0 ? (
          <p className="text-sm text-gray-400 text-center py-6">No open alerts right now — every unit is within its expected band.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {openAlerts.slice(0, 12).map((a) => (
              <div key={a.alert_id} className={`p-3 rounded-lg border flex items-start justify-between gap-2 ${
                a.severity === 'Critical' ? 'bg-red-50 border-red-200' : 'bg-amber-50 border-amber-200'
              }`}>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 mb-1">
                    <span className="text-2xs font-bold text-indigo-700 bg-indigo-100 px-1.5 py-0.5 rounded shrink-0">{a.unit_id ?? '—'}</span>
                    <span className="text-xs font-bold text-gray-800 truncate">{stripUnitPrefix(a.entity_id)} · {a.parameter}</span>
                  </div>
                  <p className="text-2xs text-gray-600 truncate">{a.observation}</p>
                </div>
                <span className={`text-2xs font-bold uppercase px-1.5 py-0.5 rounded shrink-0 ${a.severity === 'Critical' ? 'bg-red-200 text-red-800' : 'bg-amber-200 text-amber-800'}`}>
                  {a.severity}
                </span>
              </div>
            ))}
          </div>
        )}
        {openAlerts.length > 12 && (
          <p className="text-2xs text-gray-400 mt-3">Showing 12 of {openAlerts.length} open alerts — see the Alert Inbox for the full, filterable list.</p>
        )}
      </div>
    </div>
  );
}
