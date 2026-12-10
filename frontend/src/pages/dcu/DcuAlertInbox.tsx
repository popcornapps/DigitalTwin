import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Inbox, CheckCircle2, XCircle, Clock, Info, Activity, Filter, FileText, Zap, AlertTriangle, Bot } from 'lucide-react';
import { fetchDcuAlerts, searchDcuAlerts, acknowledgeDcuAlert, rejectDcuAlert, type DcuAlert, type DcuAlertCounts } from '../../lib/dcuApi';
import { LIVE_POLL_INTERVAL_MS } from '../../lib/liveBatchConstants';
import { Pagination } from '../../components/Pagination';
import { DcuSelect } from '../../components/DcuSelect';
import { stripUnitPrefix } from '../../lib/dcuFormat';

const PAGE_SIZE = 10;

type Status = 'New' | 'Acknowledged' | 'Rejected' | 'Resolved';
type Priority = 'Critical' | 'Warning';
type CardFilter = Status | 'Critical' | null;

const SOURCE_LABEL: Record<string, string> = {
  dcu_parameter: 'Parameter Deviation Agent',
  dcu_ml_classifier: 'ML Fault Classifier',
  dcu_kpi_prediction: 'KPI Prediction Agent',
};

function viewStatus(alert: DcuAlert): Status {
  if (alert.human_decision === 'Acknowledged') return 'Acknowledged';
  if (alert.human_decision === 'Rejected') return 'Rejected';
  if (alert.status === 'Resolved') return 'Resolved';
  return 'New';
}

function formatDuration(createdDateISO: string, resolvedDateISO?: string | null): string {
  const start = new Date(createdDateISO).getTime();
  const end = resolvedDateISO ? new Date(resolvedDateISO).getTime() : Date.now();
  const ms = Math.max(0, end - start);
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return '<1 min';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr${hours !== 1 ? 's' : ''}`;
  const days = Math.floor(hours / 24);
  return `${days} day${days !== 1 ? 's' : ''}`;
}

const CARD_LABELS: Record<Exclude<CardFilter, null>, string> = {
  New: 'New', Acknowledged: 'Acknowledged', Rejected: 'Rejected', Resolved: 'Resolved', Critical: 'Critical',
};

export default function DcuAlertInbox() {
  const [activeCardFilter, setActiveCardFilter] = useState<CardFilter>(null);
  const [filterPriority, setFilterPriority] = useState<string>('All');
  const [filterSource, setFilterSource] = useState<string>('All');
  const [filterUnit, setFilterUnit] = useState<string>('All');
  const [activeAlertId, setActiveAlertId] = useState<string | null>(null);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [items, setItems] = useState<DcuAlert[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<DcuAlertCounts | null>(null);
  const [historyAlerts, setHistoryAlerts] = useState<DcuAlert[] | null>(null);
  const [page, setPage] = useState(1);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  // Clamped (not just reset-on-filter-change) so a live poll shrinking the
  // result set out from under the current page - an alert resolving, say -
  // can't leave `page` pointing past the end.
  const safePage = Math.min(page, totalPages);

  // Reset to page 1 whenever a filter changes - otherwise "page 3" could
  // point past the end of a now-smaller filtered result set.
  useEffect(() => {
    setPage(1);
  }, [activeCardFilter, filterPriority, filterSource, filterUnit]);

  // Server-side-filtered + paged search (GET /api/dcu/alerts/search) - only
  // the current page's rows are transferred every poll, not the full alert
  // history (up to 500+ full-reasoning-text rows) like before.
  useEffect(() => {
    let cancelled = false;
    const viewStatusParam = activeCardFilter && activeCardFilter !== 'Critical' ? activeCardFilter : undefined;
    const severityParam = activeCardFilter === 'Critical' ? 'Critical' : (filterPriority !== 'All' ? (filterPriority as Priority) : undefined);
    const sourceParam = filterSource !== 'All' ? filterSource : undefined;
    const unitParam = filterUnit !== 'All' ? filterUnit : undefined;
    const poll = () => searchDcuAlerts({
      viewStatus: viewStatusParam, severity: severityParam, source: sourceParam, unitId: unitParam, page: safePage, pageSize: PAGE_SIZE,
    })
      .then((res) => {
        if (cancelled) return;
        setItems(res.items);
        setTotal(res.total);
        setCounts(res.counts);
      })
      .catch(() => {});
    poll();
    const interval = setInterval(poll, LIVE_POLL_INTERVAL_MS);
    return () => { cancelled = true; clearInterval(interval); };
  }, [activeCardFilter, filterPriority, filterSource, filterUnit, safePage]);

  // Only fetched (the full, unpaged alert history) when the History modal is
  // actually opened - not continuously polled, since it's an on-demand view.
  useEffect(() => {
    if (!showHistoryModal) return;
    let cancelled = false;
    fetchDcuAlerts().then((data) => { if (!cancelled) setHistoryAlerts(data); }).catch(() => {});
    return () => { cancelled = true; };
  }, [showHistoryModal]);

  const handleAction = async (id: string, action: 'Acknowledged' | 'Rejected') => {
    try {
      const updated = action === 'Acknowledged' ? await acknowledgeDcuAlert(id) : await rejectDcuAlert(id);
      setItems((prev) => prev.map((a) => (a.alert_id === id ? updated : a)));
    } catch {
      // next poll reconciles
    }
    setActiveAlertId(null);
  };

  const toggleCardFilter = (key: Exclude<CardFilter, null>) => {
    setActiveCardFilter((prev) => (prev === key ? null : key));
  };

  const priorityOf = (a: DcuAlert): Priority => (a.severity === 'Critical' ? 'Critical' : 'Warning');

  const uniqueSources = ['All', ...(counts?.sources ?? [])];
  const uniqueUnits = ['All', ...(counts?.units ?? [])];

  const kpiNew = counts?.new ?? 0;
  const kpiAck = counts?.acknowledged ?? 0;
  const kpiRej = counts?.rejected ?? 0;
  const kpiResolved = counts?.resolved ?? 0;
  const kpiCriticalOpen = counts?.critical_open ?? 0;
  const kpiOldestPending = counts?.oldest_critical_open_created_at
    ? formatDuration(counts.oldest_critical_open_created_at)
    : 'N/A';

  const activeAlert = items.find((a) => a.alert_id === activeAlertId) ?? null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showHistoryModal) setShowHistoryModal(false);
      else if (activeAlertId) setActiveAlertId(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [activeAlertId, showHistoryModal]);

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:justify-between md:items-end gap-2 border-b border-dcu-slate-200 dark:border-dcu-slate-700 pb-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 rounded text-2xs font-extrabold uppercase bg-dcu-amber-50 dark:bg-dcu-amber-900/30 text-dcu-amber-600 dark:text-dcu-amber-400 border border-dcu-amber-200 dark:border-dcu-amber-800 tracking-wider">
              DCU Inbox
            </span>
          </div>
          <h1 className="text-2xl font-bold font-dcuDisplay text-dcu-slate-900 dark:text-dcu-slate-50 mt-1.5 flex items-center gap-2">
            <Inbox className="text-dcu-amber-500 dark:text-dcu-amber-400" /> DCU Alert Inbox
          </h1>
          <p className="text-sm text-dcu-slate-500 dark:text-dcu-slate-400 mt-0.5">
            Deterministic parameter-deviation alerts and the separate ML fault classifier — independent of the Pharma inbox.
          </p>
        </div>
        <div className="mt-4 md:mt-0 flex items-end gap-4">
          <button
            onClick={() => setShowHistoryModal(true)}
            className="flex items-center gap-2 px-4 py-2 bg-white dark:bg-dcu-slate-900 border border-dcu-slate-200 dark:border-dcu-slate-700 text-dcu-slate-700 dark:text-dcu-slate-200 rounded-lg text-sm font-bold shadow-sm hover:bg-dcu-slate-50 hover:dark:bg-dcu-slate-800 transition-colors"
          >
            <Clock size={16} className="text-dcu-slate-400 dark:text-dcu-slate-500" /> View History
          </button>
        </div>
      </div>

      {/* KPI Cards Row - the primary filter control */}
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-4">
        <KPICard title="New" value={kpiNew} icon={<Zap />} color="text-dcu-steel-600 dark:text-dcu-steel-400" bg="bg-dcu-steel-50 dark:bg-dcu-steel-900/30" isActive={activeCardFilter === 'New'} onClick={() => toggleCardFilter('New')} />
        <KPICard title="Acknowledged" value={kpiAck} icon={<CheckCircle2 />} color="text-emerald-600 dark:text-emerald-400" bg="bg-emerald-50 dark:bg-emerald-900/30" isActive={activeCardFilter === 'Acknowledged'} onClick={() => toggleCardFilter('Acknowledged')} />
        <KPICard title="Rejected" value={kpiRej} icon={<XCircle />} color="text-dcu-red-600 dark:text-dcu-red-400" bg="bg-dcu-red-50 dark:bg-dcu-red-900/30" isActive={activeCardFilter === 'Rejected'} onClick={() => toggleCardFilter('Rejected')} />
        <KPICard title="Resolved" value={kpiResolved} icon={<Activity />} color="text-dcu-steel-600 dark:text-dcu-steel-400" bg="bg-dcu-steel-50 dark:bg-dcu-steel-900/30" isActive={activeCardFilter === 'Resolved'} onClick={() => toggleCardFilter('Resolved')} />
        <CriticalAttentionCard criticalOpen={kpiCriticalOpen} oldestPending={kpiOldestPending} isActive={activeCardFilter === 'Critical'} onClick={() => toggleCardFilter('Critical')} />
      </div>

      {/* Local Filters */}
      <div className="flex flex-col sm:flex-row gap-4 items-center justify-between border-b border-dcu-slate-100 dark:border-dcu-slate-800 pb-2">
        <div className="flex items-center gap-2 text-sm text-dcu-slate-400 dark:text-dcu-slate-500 font-bold shrink-0">
          <Filter size={14} /> FILTERS
        </div>
        <div className="flex flex-wrap items-center gap-3 w-full">
          <DcuSelect
            size="sm"
            value={filterPriority}
            onChange={setFilterPriority}
            options={[
              { value: 'All', label: 'All Severities' },
              { value: 'Critical', label: 'Critical' },
              { value: 'Warning', label: 'Warning' },
            ]}
          />
          <DcuSelect
            size="sm"
            value={filterSource}
            onChange={setFilterSource}
            options={uniqueSources.map((s) => ({ value: s, label: s === 'All' ? 'All Sources' : (SOURCE_LABEL[s] ?? s) }))}
          />
          <DcuSelect
            size="sm"
            value={filterUnit}
            onChange={setFilterUnit}
            options={uniqueUnits.map((u) => ({ value: u, label: u === 'All' ? 'All DCUs' : u }))}
          />
        </div>
      </div>

      {/* Main Interface: Full Width List */}
      <div className="flex flex-col gap-4">
        <div className="bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-100 dark:border-dcu-slate-800 shadow-sm flex-1 overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-dcu-slate-50 dark:border-dcu-slate-800 flex justify-between items-center flex-wrap gap-2">
            <h2 className="text-sm font-bold text-dcu-slate-800 dark:text-dcu-slate-100 uppercase tracking-widest flex items-center gap-2">
              <FileText size={16} className="text-dcu-slate-400 dark:text-dcu-slate-500" /> Alert Log
            </h2>
            <div className="flex items-center gap-3">
              {activeCardFilter && (
                <span className="text-2xs font-bold text-dcu-slate-500 dark:text-dcu-slate-400">
                  Showing: {CARD_LABELS[activeCardFilter]}
                  <button onClick={() => setActiveCardFilter(null)} className="ml-2 text-dcu-steel-600 dark:text-dcu-steel-400 hover:text-dcu-steel-800 dark:hover:text-dcu-steel-200 normal-case font-bold">Show All ×</button>
                </span>
              )}
              <span className="text-2xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500">{total} items</span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-dcu-slate-100 dark:border-dcu-slate-800 text-dcu-slate-400 dark:text-dcu-slate-500">
                  <th className="px-5 py-3 text-2xs font-bold uppercase tracking-wider">ID & Time</th>
                  <th className="px-4 py-3 text-2xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider">Unit</th>
                  <th className="px-4 py-3 text-2xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider">Entity / Parameter & Source</th>
                  <th className="px-4 py-3 text-2xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider">Severity</th>
                  <th className="px-4 py-3 text-2xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-dcu-slate-50 dark:divide-dcu-slate-800">
                {items.length === 0 ? (
                  <tr><td colSpan={5} className="px-5 py-8 text-center text-sm font-semibold text-dcu-slate-400 dark:text-dcu-slate-500">
                    {activeCardFilter ? `No ${CARD_LABELS[activeCardFilter]} alerts recorded.` : 'No alerts currently need attention.'}
                  </td></tr>
                ) : (
                  items.map((a) => {
                    const isActive = activeAlertId === a.alert_id;
                    const status = viewStatus(a);
                    return (
                      <tr key={a.alert_id} onClick={() => setActiveAlertId(a.alert_id)} className={`cursor-pointer transition-all ${isActive ? 'bg-dcu-steel-50/20 dark:bg-dcu-steel-900/30' : 'hover:bg-dcu-slate-50/50 hover:dark:bg-dcu-slate-800'}`}>
                        <td className="px-5 py-4 align-top whitespace-nowrap">
                          <div className={`text-xs font-black ${isActive ? 'text-dcu-steel-600 dark:text-dcu-steel-400' : 'text-dcu-slate-700 dark:text-dcu-slate-200'}`}>{a.alert_id}</div>
                          <div className="text-2xs text-dcu-slate-400 dark:text-dcu-slate-500 font-bold mt-0.5">{new Date(a.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
                        </td>
                        <td className="px-4 py-4 align-top">
                          <span className="text-2xs font-bold text-dcu-steel-700 dark:text-dcu-steel-400 bg-dcu-steel-50 dark:bg-dcu-steel-900/30 px-2 py-0.5 rounded border border-dcu-steel-100 dark:border-dcu-steel-800 whitespace-nowrap">
                            {a.unit_id ?? '—'}
                          </span>
                        </td>
                        <td className="px-4 py-4 align-top">
                          <div className="text-sm font-bold text-dcu-slate-800 dark:text-dcu-slate-100">{stripUnitPrefix(a.entity_id)} · {a.parameter}</div>
                          <div className="text-2xs text-dcu-slate-500 dark:text-dcu-slate-400 font-bold mt-1 max-w-[280px] truncate">{SOURCE_LABEL[a.source] ?? a.source}</div>
                        </td>
                        <td className="px-4 py-4 align-top"><Badge type="priority" value={priorityOf(a)} /></td>
                        <td className="px-4 py-4 align-top"><Badge type="status" value={status} /></td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          <Pagination
            page={safePage}
            totalPages={totalPages}
            totalItems={total}
            pageSize={PAGE_SIZE}
            itemLabel="alerts"
            onPageChange={setPage}
          />
        </div>
      </div>

      {/* Alert Preview Modal */}
      {activeAlert && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-white/70 dark:bg-dcu-slate-900 backdrop-blur-[2px]" onClick={() => setActiveAlertId(null)}>
          <div role="dialog" aria-modal="true" className="bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-200 dark:border-dcu-slate-700 shadow-[0_20px_60px_-15px_rgba(0,0,0,0.15)] relative w-full max-w-2xl flex flex-col max-h-full overflow-hidden pointer-events-auto animate-fade-in-content ring-1 ring-black/5" onClick={(e) => e.stopPropagation()}>
            <div className="px-6 py-4 border-b border-dcu-slate-100 dark:border-dcu-slate-800 flex justify-between items-center bg-dcu-slate-50 dark:bg-dcu-slate-800 shrink-0">
              <h2 className="text-sm font-bold text-dcu-slate-800 dark:text-dcu-slate-100 uppercase tracking-widest flex items-center gap-2">
                <Info size={16} className="text-dcu-steel-500" /> Alert Preview
              </h2>
              <button onClick={() => setActiveAlertId(null)} className="p-1 hover:bg-dcu-slate-200 hover:dark:bg-dcu-slate-700 rounded-md text-dcu-slate-500 dark:text-dcu-slate-400 transition-colors"><XCircle size={18} /></button>
            </div>
            <div className="p-6 overflow-y-auto flex-1 space-y-6">
              <div>
                <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-bold text-dcu-steel-600 dark:text-dcu-steel-400 bg-dcu-steel-50 dark:bg-dcu-steel-900/30 px-2 py-0.5 rounded border border-dcu-steel-100 dark:border-dcu-steel-800 uppercase tracking-wider">{SOURCE_LABEL[activeAlert.source] ?? activeAlert.source}</span>
                    {/* Honest record of which reasoning path actually produced
                        likely_root_cause/recommended_action/urgency/
                        operational_impact below - never guessed from the UI
                        side (see app.dcu.dcu_llm_agent). Absent entirely for
                        dcu_ml_classifier alerts, which this feature doesn't touch. */}
                    {activeAlert.reasoning_source && (
                      <span
                        title={activeAlert.reasoning_source === 'llm'
                          ? 'This explanation was generated by the real AI agent (Azure OpenAI).'
                          : 'This explanation is a deterministic template, not AI-generated.'}
                        className={`text-2xs font-bold uppercase tracking-wider rounded px-2 py-0.5 inline-flex items-center gap-1 border ${
                          activeAlert.reasoning_source === 'llm'
                            ? 'text-dcu-steel-700 dark:text-dcu-steel-400 bg-dcu-steel-50 dark:bg-dcu-steel-900/30 border-dcu-steel-100 dark:border-dcu-steel-800'
                            : 'text-dcu-slate-500 dark:text-dcu-slate-400 bg-dcu-slate-100 dark:bg-dcu-slate-800 border-dcu-slate-200 dark:border-dcu-slate-700'
                        }`}
                      >
                        {activeAlert.reasoning_source === 'llm' ? <Bot size={11} /> : <Info size={11} />}
                        {activeAlert.reasoning_source === 'llm' ? 'AI Generated' : 'Static Template'}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge type="priority" value={priorityOf(activeAlert)} />
                    <Badge type="status" value={viewStatus(activeAlert)} />
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-wrap mt-1">
                  <span className="text-2xs font-bold text-dcu-steel-700 dark:text-dcu-steel-400 bg-dcu-steel-50 dark:bg-dcu-steel-900/30 px-2 py-0.5 rounded border border-dcu-steel-100 dark:border-dcu-steel-800">
                    {activeAlert.unit_id ?? 'Unknown Unit'}
                  </span>
                </div>
                <h3 className="text-xl font-black text-dcu-slate-900 dark:text-dcu-slate-50 leading-tight mt-1">{stripUnitPrefix(activeAlert.entity_id)} · {activeAlert.parameter}</h3>
                <div className="text-sm text-dcu-slate-500 dark:text-dcu-slate-400 font-bold mt-1.5 flex items-center gap-2 flex-wrap">
                  <span className="bg-dcu-slate-100 dark:bg-dcu-slate-800 px-2 py-0.5 rounded border border-dcu-slate-200 dark:border-dcu-slate-700 text-dcu-slate-700 dark:text-dcu-slate-200">Detected at minute {activeAlert.detected_at_elapsed_minutes}</span>
                  {activeAlert.urgency && (
                    <span className="bg-dcu-amber-50 dark:bg-dcu-amber-900/30 px-2 py-0.5 rounded border border-dcu-amber-200 dark:border-dcu-amber-800 text-dcu-amber-700 dark:text-dcu-amber-400">{activeAlert.urgency}</span>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 bg-dcu-slate-50/50 dark:bg-dcu-slate-800 p-4 rounded-dcu-card border border-dcu-slate-100 dark:border-dcu-slate-800">
                <div>
                  <span className="text-2xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-widest block mb-1">Created</span>
                  <p className="text-sm font-bold text-dcu-slate-800 dark:text-dcu-slate-100">{new Date(activeAlert.created_at).toLocaleString()}</p>
                </div>
                <div>
                  <span className="text-2xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-widest block mb-1">Pending Duration</span>
                  <p className="text-sm font-bold text-dcu-slate-800 dark:text-dcu-slate-100">
                    {formatDuration(activeAlert.created_at, activeAlert.resolved_at)}
                    {!activeAlert.resolved_at && <span className="ml-1.5 font-semibold text-dcu-amber-600 dark:text-dcu-amber-400 text-xs">(ongoing)</span>}
                  </p>
                </div>
              </div>

              <div>
                <span className="text-2xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-widest block mb-1.5">Observation</span>
                <div className="text-sm text-dcu-slate-700 dark:text-dcu-slate-200 leading-relaxed font-medium bg-dcu-steel-50/30 dark:bg-dcu-steel-900/30 p-4 rounded-dcu-card border border-dcu-steel-100/50 dark:border-dcu-steel-800">
                  <p>{activeAlert.observation}</p>
                </div>
              </div>

              {activeAlert.likely_root_cause && (
                <div>
                  <span className="text-2xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-widest block mb-1.5">Likely Root Cause</span>
                  <div className="text-sm text-dcu-slate-700 dark:text-dcu-slate-200 leading-relaxed font-medium bg-dcu-slate-50 dark:bg-dcu-slate-800 p-4 rounded-dcu-card border border-dcu-slate-100 dark:border-dcu-slate-800">
                    <p>{activeAlert.likely_root_cause}</p>
                  </div>
                </div>
              )}

              {activeAlert.recommended_action && (
                <div className="bg-dcu-slate-50 dark:bg-dcu-slate-800 p-4 rounded-dcu-card border border-dcu-slate-100 dark:border-dcu-slate-800">
                  <span className="text-2xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-widest block mb-1.5">Recommended Action</span>
                  <p className="text-sm text-dcu-slate-900 dark:text-dcu-slate-50 leading-relaxed font-bold whitespace-pre-line">{activeAlert.recommended_action}</p>
                </div>
              )}

              {activeAlert.operational_impact && (
                <div>
                  <span className="text-2xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-widest block mb-1.5">Operational Impact</span>
                  <p className="text-sm text-dcu-slate-700 dark:text-dcu-slate-200 leading-relaxed italic">{activeAlert.operational_impact}</p>
                </div>
              )}
            </div>
            <div className="p-5 border-t border-dcu-slate-100 dark:border-dcu-slate-800 bg-dcu-slate-50 dark:bg-dcu-slate-800 flex gap-3 shrink-0">
              <button
                onClick={() => handleAction(activeAlert.alert_id, 'Acknowledged')}
                disabled={activeAlert.human_decision === 'Acknowledged'}
                className={`flex-1 py-2.5 px-4 rounded-dcu-card text-sm font-bold transition-colors ${activeAlert.human_decision === 'Acknowledged' ? 'bg-dcu-slate-200 dark:bg-dcu-slate-700 text-dcu-slate-400 dark:text-dcu-slate-500 cursor-not-allowed' : 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-sm'}`}
              >
                {activeAlert.human_decision === 'Acknowledged' ? 'Already Acknowledged' : 'Acknowledge'}
              </button>
              <button
                onClick={() => handleAction(activeAlert.alert_id, 'Rejected')}
                disabled={activeAlert.human_decision === 'Rejected'}
                className={`flex-1 py-2.5 px-4 rounded-dcu-card text-sm font-bold transition-colors ${activeAlert.human_decision === 'Rejected' ? 'bg-dcu-slate-200 dark:bg-dcu-slate-700 text-dcu-slate-400 dark:text-dcu-slate-500 cursor-not-allowed' : 'bg-white dark:bg-dcu-slate-900 text-dcu-red-600 dark:text-dcu-red-400 border border-dcu-red-200 dark:border-dcu-red-800 hover:bg-dcu-red-50 hover:dark:bg-dcu-red-900/30 shadow-sm'}`}
              >
                {activeAlert.human_decision === 'Rejected' ? 'Already Rejected' : 'Reject'}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {/* History Modal */}
      {showHistoryModal && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-white/70 dark:bg-dcu-slate-900 backdrop-blur-[2px]" onClick={() => setShowHistoryModal(false)}>
          <div role="dialog" aria-modal="true" className="bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-200 dark:border-dcu-slate-700 shadow-[0_20px_60px_-15px_rgba(0,0,0,0.15)] relative w-full max-w-2xl flex flex-col max-h-full overflow-hidden pointer-events-auto animate-fade-in-content ring-1 ring-black/5" onClick={(e) => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-dcu-slate-100 dark:border-dcu-slate-800 flex justify-between items-center bg-dcu-slate-50 dark:bg-dcu-slate-800 shrink-0">
              <h2 className="text-sm font-bold text-dcu-slate-800 dark:text-dcu-slate-100 uppercase tracking-widest flex items-center gap-2"><Activity size={16} className="text-dcu-steel-500" /> Alert History</h2>
              <button onClick={() => setShowHistoryModal(false)} className="p-1 hover:bg-dcu-slate-200 hover:dark:bg-dcu-slate-700 rounded-md text-dcu-slate-500 dark:text-dcu-slate-400 transition-colors"><XCircle size={18} /></button>
            </div>
            <div className="overflow-y-auto overflow-x-auto flex-1">
              {historyAlerts === null ? (
                <p className="text-sm text-dcu-slate-400 dark:text-dcu-slate-500 text-center py-8">Loading…</p>
              ) : historyAlerts.length === 0 ? (
                <p className="text-sm text-dcu-slate-400 dark:text-dcu-slate-500 text-center py-8">No alerts recorded yet.</p>
              ) : (
                <table className="w-full text-left border-collapse">
                  <thead className="sticky top-0 bg-white dark:bg-dcu-slate-900">
                    <tr className="border-b border-dcu-slate-100 dark:border-dcu-slate-800 text-dcu-slate-400 dark:text-dcu-slate-500">
                      <th className="px-5 py-3 text-2xs font-bold uppercase tracking-wider whitespace-nowrap">Time</th>
                      <th className="px-4 py-3 text-2xs font-bold uppercase tracking-wider">Unit</th>
                      <th className="px-4 py-3 text-2xs font-bold uppercase tracking-wider">Entity / Parameter</th>
                      <th className="px-5 py-3 text-2xs font-bold uppercase tracking-wider">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-dcu-slate-50 dark:divide-dcu-slate-800">
                    {historyAlerts.map((a) => (
                      <tr key={a.alert_id} className="hover:bg-dcu-slate-50/50 hover:dark:bg-dcu-slate-800">
                        <td className="px-5 py-3 align-top whitespace-nowrap">
                          <div className="text-xs font-bold text-dcu-slate-700 dark:text-dcu-slate-200">{new Date(a.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
                          <div className="text-2xs text-dcu-slate-400 dark:text-dcu-slate-500">{new Date(a.created_at).toLocaleDateString()}</div>
                        </td>
                        <td className="px-4 py-3 align-top">
                          <span className="text-2xs font-bold text-dcu-steel-700 dark:text-dcu-steel-400 bg-dcu-steel-50 dark:bg-dcu-steel-900/30 px-2 py-0.5 rounded border border-dcu-steel-100 dark:border-dcu-steel-800 whitespace-nowrap">
                            {a.unit_id ?? '—'}
                          </span>
                        </td>
                        <td className="px-4 py-3 align-top text-sm text-dcu-slate-800 dark:text-dcu-slate-100 font-medium max-w-[293px] truncate">{stripUnitPrefix(a.entity_id)} · {a.parameter}</td>
                        <td className="px-5 py-3 align-top"><Badge type="status" value={viewStatus(a)} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

function KPICard({ title, value, icon, color, bg, isActive, onClick }: {
  title: string, value: number, icon: React.ReactNode, color: string, bg: string, isActive: boolean, onClick: () => void,
}) {
  return (
    <button onClick={onClick} className={`text-left bg-white dark:bg-dcu-slate-900 rounded-dcu-card border shadow-sm p-4 flex items-center gap-3 transition-all hover:shadow-md ${isActive ? 'border-dcu-steel-400 ring-2 ring-dcu-steel-100' : 'border-dcu-slate-100 dark:border-dcu-slate-800 hover:border-dcu-slate-200 hover:dark:border-dcu-slate-700'}`}>
      <div className={`p-2.5 rounded-lg ${bg} ${color}`}>{React.cloneElement(icon as React.ReactElement, { size: 18 })}</div>
      <div>
        <p className="text-xl font-black text-dcu-slate-900 dark:text-dcu-slate-50 leading-none">{value}</p>
        <p className="text-2xs text-dcu-slate-500 dark:text-dcu-slate-400 font-bold uppercase tracking-wider leading-tight mt-1">{title}</p>
      </div>
    </button>
  );
}

function CriticalAttentionCard({ criticalOpen, oldestPending, isActive, onClick }: {
  criticalOpen: number, oldestPending: string, isActive: boolean, onClick: () => void,
}) {
  return (
    <button onClick={onClick} className={`text-left bg-white dark:bg-dcu-slate-900 rounded-dcu-card border shadow-sm p-4 transition-all hover:shadow-md ${isActive ? 'border-dcu-amber-400 dark:border-dcu-amber-700 ring-2 ring-dcu-amber-100' : 'border-dcu-slate-100 dark:border-dcu-slate-800 hover:border-dcu-slate-200 hover:dark:border-dcu-slate-700'}`}>
      <div className="flex items-center gap-2 mb-3">
        <div className="p-2 rounded-lg bg-dcu-amber-50 dark:bg-dcu-amber-900/30 text-dcu-amber-600 dark:text-dcu-amber-400"><AlertTriangle size={18} /></div>
        <p className="text-2xs text-dcu-slate-500 dark:text-dcu-slate-400 font-bold uppercase tracking-wider leading-tight">Critical Attention</p>
      </div>
      <div className="space-y-2">
        <div className="flex justify-between items-center">
          <span className="text-2xs text-dcu-slate-500 dark:text-dcu-slate-400 font-semibold uppercase tracking-wide">Critical Open</span>
          <span className="text-base font-black text-dcu-red-600 dark:text-dcu-red-400">{criticalOpen}</span>
        </div>
        <div className="flex justify-between items-center">
          <span className="text-2xs text-dcu-slate-500 dark:text-dcu-slate-400 font-semibold uppercase tracking-wide">Oldest Pending</span>
          <span className="text-base font-black text-dcu-slate-700 dark:text-dcu-slate-200">{oldestPending}</span>
        </div>
      </div>
    </button>
  );
}

function Badge({ type, value }: { type: 'priority' | 'status', value: string }) {
  let styles = '';
  if (type === 'priority') {
    styles = value === 'Critical' ? 'bg-dcu-red-100 dark:bg-dcu-red-900/40 text-dcu-red-800 dark:text-dcu-red-300 border-dcu-red-200 dark:border-dcu-red-800' : 'bg-dcu-amber-100 dark:bg-dcu-amber-900/40 text-dcu-amber-800 dark:text-dcu-amber-300 border-dcu-amber-200 dark:border-dcu-amber-800';
  } else {
    if (value === 'New') styles = 'bg-dcu-steel-100 dark:bg-dcu-steel-900/40 text-dcu-steel-800 dark:text-dcu-steel-300 border-dcu-steel-200 dark:border-dcu-steel-800 font-black';
    else if (value === 'Acknowledged') styles = 'bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800';
    else if (value === 'Rejected') styles = 'bg-dcu-slate-100 dark:bg-dcu-slate-800 text-dcu-slate-500 dark:text-dcu-slate-400 border-dcu-slate-200 dark:border-dcu-slate-700';
    else styles = 'bg-dcu-steel-50 dark:bg-dcu-steel-900/30 text-dcu-steel-700 dark:text-dcu-steel-400 border-dcu-steel-200 dark:border-dcu-steel-800';
  }
  return <span className={`inline-flex px-2 py-0.5 rounded text-2xs font-bold uppercase tracking-wider border ${styles}`}>{value}</span>;
}
