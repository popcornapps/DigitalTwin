import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend } from 'recharts';
import { Search, Activity, Clock, Package, FlaskConical, XCircle, Loader2, AlertTriangle, GitCompare } from 'lucide-react';
import type { ReactNode } from 'react';
import { KPIInfoModal } from '../../components/KPIInfoModal';
import { Pagination } from '../../components/Pagination';
import { DcuSelect } from '../../components/DcuSelect';
import { DCU_KPI_DEFINITIONS } from '../../lib/dcuKpiDefinitions';
import { stripUnitPrefix } from '../../lib/dcuFormat';
import { useTheme } from '../../context/ThemeContext';
import { getDcuChartPalette } from '../../lib/chartTheme';
import {
  fetchDcuCycles, fetchDcuCycleDetail, fetchDcuCycleTelemetry, fetchDcuParameterConfig,
  type DcuCycle, type DcuCycleDetail, type DcuGoldenCyclePoint, type DcuParameterConfig,
} from '../../lib/dcuApi';

const PAGE_SIZE = 10;
const MAX_COMPARE = 4;

// Validated categorical palette (blue/orange/aqua/yellow), assigned by
// selection order - fixed order, never recycled/repainted when the
// selection changes (see the dataviz skill's color-formula reference).
const COMPARE_COLORS = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100'];

const STATUS_STYLES: Record<string, string> = {
  Running: 'bg-dcu-steel-100 dark:bg-dcu-steel-900/40 text-dcu-steel-800 dark:text-dcu-steel-300',
  Completed: 'bg-green-100 dark:bg-green-900/40 text-green-800 dark:text-green-300',
};

const FAULT_STYLES: Record<string, string> = {
  Normal: 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300',
};
const DEFAULT_FAULT_STYLE = 'bg-dcu-amber-100 dark:bg-dcu-amber-900/40 text-dcu-amber-800 dark:text-dcu-amber-300';

function KpiCard({ label, value, icon, color, onClick, hint }: { label: string; value: string; icon: ReactNode; color: string; onClick?: () => void; hint?: string }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      onClick={onClick}
      className={`text-left bg-dcu-slate-50/50 dark:bg-dcu-slate-800 rounded-dcu-card p-4 border border-dcu-slate-100 dark:border-dcu-slate-800 flex flex-col justify-between hover:bg-white hover:dark:bg-dcu-slate-900 hover:shadow-sm transition-all ${onClick ? 'cursor-pointer hover:ring-2 hover:ring-dcu-steel-100' : ''}`}
    >
      <span className="text-xs font-semibold text-dcu-slate-500 dark:text-dcu-slate-400 tracking-wide uppercase">{label}</span>
      <div className="flex items-center justify-between mt-3">
        <div className={`p-2 rounded-lg ${color}`}>{icon}</div>
        <span className="text-lg font-bold text-dcu-slate-900 dark:text-dcu-slate-50">{value}</span>
      </div>
      {hint && <span className="text-2xs font-semibold text-dcu-steel-400 mt-2">{hint}</span>}
    </Tag>
  );
}


const formatDateTime = (iso: string) => new Date(iso).toLocaleString(undefined, {
  year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
});

export default function DcuDrumCycleExplorer() {
  const { theme } = useTheme();
  const chart = getDcuChartPalette(theme === 'dark');
  const [cycles, setCycles] = useState<DcuCycle[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [drumFilter, setDrumFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState('All');
  const [page, setPage] = useState(1);

  const [activeCycleId, setActiveCycleId] = useState<string | null>(null);
  const [activeDetail, setActiveDetail] = useState<DcuCycleDetail | null>(null);
  const [activeKPIId, setActiveKPIId] = useState<string | null>(null);

  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [showCompare, setShowCompare] = useState(false);
  const [compareDetails, setCompareDetails] = useState<Record<string, DcuCycleDetail>>({});
  const [compareTelemetry, setCompareTelemetry] = useState<Record<string, DcuGoldenCyclePoint[]>>({});
  const [paramConfig, setParamConfig] = useState<DcuParameterConfig[]>([]);
  const [compareParamKey, setCompareParamKey] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchDcuCycles(undefined, 100)
      .then((data) => { if (!cancelled) setCycles(data); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!activeCycleId) { setActiveDetail(null); return; }
    let cancelled = false;
    fetchDcuCycleDetail(activeCycleId).then((d) => { if (!cancelled) setActiveDetail(d); }).catch(() => {});
    return () => { cancelled = true; };
  }, [activeCycleId]);

  // Parameter list for the trend selector - fetched once, the first time
  // Compare is opened.
  useEffect(() => {
    if (!showCompare || paramConfig.length > 0) return;
    let cancelled = false;
    fetchDcuParameterConfig()
      .then((cfg) => {
        if (cancelled) return;
        setParamConfig(cfg);
        setCompareParamKey((prev) => prev || cfg[0]?.key || '');
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [showCompare, paramConfig.length]);

  // Fetch each selected cycle's outcome/lab-result + full telemetry once,
  // the first time it's selected - every selected cycle (Golden Cycle or
  // an ordinary one, doesn't matter which) is fetched the exact same way.
  useEffect(() => {
    if (!showCompare) return;
    const missing = compareIds.filter((id) => !compareDetails[id] || !compareTelemetry[id]);
    if (missing.length === 0) return;
    let cancelled = false;
    Promise.all(missing.map((id) =>
      Promise.all([fetchDcuCycleDetail(id), fetchDcuCycleTelemetry(id)])
        .then(([detail, tele]) => [id, detail, tele.points] as const)
        .catch(() => null),
    )).then((results) => {
      if (cancelled) return;
      setCompareDetails((prev) => {
        const next = { ...prev };
        for (const r of results) if (r) next[r[0]] = r[1];
        return next;
      });
      setCompareTelemetry((prev) => {
        const next = { ...prev };
        for (const r of results) if (r) next[r[0]] = r[2];
        return next;
      });
    });
    return () => { cancelled = true; };
  }, [showCompare, compareIds, compareDetails, compareTelemetry]);

  const toggleCompare = (cycleId: string) => {
    setCompareIds((prev) => {
      if (prev.includes(cycleId)) return prev.filter((id) => id !== cycleId);
      if (prev.length >= MAX_COMPARE) return prev;
      return [...prev, cycleId];
    });
  };

  const closeCompare = () => {
    setShowCompare(false);
    setCompareIds([]);
    setCompareDetails({});
    setCompareTelemetry({});
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (activeKPIId) setActiveKPIId(null);
      else if (activeCycleId) setActiveCycleId(null);
      else if (showCompare) closeCompare();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [activeCycleId, activeKPIId, showCompare]);

  const filteredCycles = useMemo(() => {
    let result = [...cycles];
    if (search.trim()) {
      const s = search.toLowerCase();
      result = result.filter((c) => c.cycle_id.toLowerCase().includes(s) || c.fault_label.toLowerCase().includes(s));
    }
    // Filters by the DRUM-A/DRUM-B suffix, not the full unit-prefixed
    // drum_id - a drum letter is a logical filter across BOTH units here
    // (table already displays ids with the unit prefix stripped), so
    // selecting 'DRUM-A' matches DCU-1-DRUM-A and DCU-2-DRUM-A alike.
    if (drumFilter !== 'All') result = result.filter((c) => stripUnitPrefix(c.drum_id) === drumFilter);
    if (statusFilter !== 'All') result = result.filter((c) => c.status === statusFilter);
    return result;
  }, [cycles, search, drumFilter, statusFilter]);

  // Deduped by drum LETTER (A/B), not the full unit-prefixed drum_id - two
  // entries per unit would otherwise render as identical 'DRUM-A'/'DRUM-B'
  // options once the unit prefix is stripped for display.
  const uniqueDrumIds = useMemo(
    () => Array.from(new Set(cycles.map((c) => stripUnitPrefix(c.drum_id)))).sort(),
    [cycles],
  );

  // Reset to page 1 whenever a filter changes - otherwise "page 3" could
  // point past the end of a now-shorter filtered list.
  useEffect(() => {
    setPage(1);
  }, [search, drumFilter, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredCycles.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedCycles = useMemo(
    () => filteredCycles.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filteredCycles, safePage],
  );

  const activeCycle = cycles.find((c) => c.cycle_id === activeCycleId) ?? null;
  const yieldPct = activeCycle?.fresh_feed_processed_tons && activeCycle?.coke_produced_tons
    ? ((activeCycle.coke_produced_tons / activeCycle.fresh_feed_processed_tons) * 100)
    : null;
  const cycleHours = activeCycle?.completed_at
    ? (new Date(activeCycle.completed_at).getTime() - new Date(activeCycle.started_at).getTime()) / 3_600_000
    : null;

  const cycleOutcome = (c: DcuCycle) => ({
    yieldPct: c.fresh_feed_processed_tons && c.coke_produced_tons
      ? (c.coke_produced_tons / c.fresh_feed_processed_tons) * 100 : null,
    durationHrs: c.completed_at
      ? (new Date(c.completed_at).getTime() - new Date(c.started_at).getTime()) / 3_600_000 : null,
  });

  const compareCycles = compareIds
    .map((id) => cycles.find((c) => c.cycle_id === id))
    .filter((c): c is DcuCycle => c != null);

  const compareParamCfg = paramConfig.find((p) => p.key === compareParamKey);
  const compareChartData = useMemo(() => {
    if (!compareParamKey || compareIds.length === 0) return [];
    const seriesByCycle = compareIds.map(
      (id) => new Map((compareTelemetry[id] ?? []).map((p) => [p.elapsed_minutes, p.parameters[compareParamKey]])),
    );
    const allMinutes = Array.from(new Set(seriesByCycle.flatMap((m) => Array.from(m.keys())))).sort((a, b) => a - b);
    return allMinutes.map((m) => {
      const row: Record<string, number | undefined> = { elapsed_minutes: m };
      compareIds.forEach((id, idx) => { row[id] = seriesByCycle[idx].get(m); });
      return row;
    });
  }, [compareIds, compareTelemetry, compareParamKey]);

  if (loading) {
    return (
      <div className="max-w-7xl mx-auto flex flex-col items-center justify-center h-96 gap-3 text-dcu-slate-500 dark:text-dcu-slate-400">
        <Loader2 className="animate-spin" size={28} />
        <p className="text-sm font-medium">Loading drum cycles from the API…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="max-w-7xl mx-auto">
        <div className="bg-dcu-red-50 dark:bg-dcu-red-900/30 border border-dcu-red-200 dark:border-dcu-red-800 rounded-dcu-card p-6 flex items-start gap-3">
          <AlertTriangle className="text-dcu-red-500 mt-0.5 shrink-0" size={20} />
          <div>
            <h2 className="text-sm font-bold text-dcu-red-800 dark:text-dcu-red-300">Could not load drum cycles</h2>
            <p className="text-xs text-dcu-red-700 dark:text-dcu-red-400 mt-1 leading-relaxed">{error}</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-end gap-4">
        <div>
          <h1 className="text-2xl font-bold font-dcuDisplay text-dcu-slate-900 dark:text-dcu-slate-50">Drum Cycle Explorer</h1>
          <p className="text-sm text-dcu-slate-500 dark:text-dcu-slate-400">
            Browsing all {cycles.length} drum cycles ({cycles.filter((c) => c.status === 'Running').length} live, {cycles.filter((c) => c.status === 'Completed').length} completed)
          </p>
        </div>
        <div className="flex flex-wrap gap-4 items-center">
          <div className="flex items-center bg-white dark:bg-dcu-slate-900 border border-dcu-slate-200 dark:border-dcu-slate-700 rounded-md px-3 py-2">
            <Search size={16} className="text-dcu-slate-400 dark:text-dcu-slate-500 mr-2" />
            <input
              type="text"
              placeholder="Search cycles..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="text-sm outline-none w-48 bg-white dark:bg-dcu-slate-900 text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-dcu-slate-400"
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-dcu-slate-500 dark:text-dcu-slate-400 uppercase">Drum:</span>
            <DcuSelect
              size="sm"
              value={drumFilter}
              onChange={setDrumFilter}
              options={[{ value: 'All', label: 'All' }, ...uniqueDrumIds.map((id) => ({ value: id, label: id }))]}
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-dcu-slate-500 dark:text-dcu-slate-400 uppercase">Status:</span>
            <DcuSelect
              size="sm"
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { value: 'All', label: 'All' },
                { value: 'Running', label: 'Running' },
                { value: 'Completed', label: 'Completed' },
              ]}
            />
          </div>
          <button
            onClick={() => setShowCompare(true)}
            disabled={compareIds.length < 2}
            className="flex items-center gap-1.5 text-sm font-medium px-3 py-2 rounded-md border border-dcu-slate-200 dark:border-dcu-slate-700 bg-white dark:bg-dcu-slate-900 text-dcu-slate-700 dark:text-dcu-slate-200 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-dcu-slate-50 hover:dark:bg-dcu-slate-800 transition-colors"
          >
            <GitCompare size={16} /> Compare Cycles {compareIds.length > 0 ? `(${compareIds.length})` : ''}
          </button>
        </div>
      </div>

      <div className="bg-white dark:bg-dcu-slate-900 rounded-lg shadow-sm border border-dcu-slate-200 dark:border-dcu-slate-700 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-dcu-slate-600 dark:text-dcu-slate-400">
            <thead className="bg-dcu-slate-50 dark:bg-dcu-slate-800 border-b border-dcu-slate-200 dark:border-dcu-slate-700 text-dcu-slate-700 dark:text-dcu-slate-200 uppercase">
              <tr>
                <th className="px-4 py-4 font-semibold w-10"></th>
                <th className="px-6 py-4 font-semibold">Cycle ID</th>
                <th className="px-6 py-4 font-semibold">Drum</th>
                <th className="px-6 py-4 font-semibold">Started</th>
                <th className="px-6 py-4 font-semibold">Status</th>
                <th className="px-6 py-4 font-semibold">Fault Label</th>
                <th className="px-6 py-4 font-semibold">Phase</th>
                <th className="px-6 py-4 font-semibold">Coke Yield</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-dcu-slate-100 dark:divide-dcu-slate-800">
              {pagedCycles.map((c) => {
                const y = c.fresh_feed_processed_tons && c.coke_produced_tons ? ((c.coke_produced_tons / c.fresh_feed_processed_tons) * 100).toFixed(1) + '%' : '—';
                const checked = compareIds.includes(c.cycle_id);
                const comparable = c.status === 'Completed';
                return (
                  <tr key={c.cycle_id} className="hover:bg-dcu-slate-50 hover:dark:bg-dcu-slate-800 cursor-pointer" onClick={() => setActiveCycleId(c.cycle_id)}>
                    <td className="px-4 py-4" onClick={(e) => e.stopPropagation()}>
                      {comparable && (
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!checked && compareIds.length >= MAX_COMPARE}
                          onChange={() => toggleCompare(c.cycle_id)}
                          title="Select for comparison"
                          className="h-4 w-4 rounded border-dcu-slate-300 dark:border-dcu-slate-600 accent-dcu-steel-600 focus:ring-dcu-steel-500 disabled:opacity-30"
                        />
                      )}
                    </td>
                    <td className="px-6 py-4 font-medium text-dcu-steel-600 dark:text-dcu-steel-400">{stripUnitPrefix(c.cycle_id)}</td>
                    <td className="px-6 py-4">{stripUnitPrefix(c.drum_id)}</td>
                    <td className="px-6 py-4">{formatDateTime(c.started_at)}</td>
                    <td className="px-6 py-4"><span className={`px-2 py-1 rounded-full text-xs font-medium ${STATUS_STYLES[c.status] ?? 'bg-dcu-slate-100 dark:bg-dcu-slate-800 text-dcu-slate-700 dark:text-dcu-slate-200'}`}>{c.status}</span></td>
                    <td className="px-6 py-4"><span className={`px-2 py-1 rounded-full text-xs font-medium ${FAULT_STYLES[c.fault_label] ?? DEFAULT_FAULT_STYLE}`}>{c.fault_label}</span></td>
                    <td className="px-6 py-4 capitalize">{c.phase.replace('_', ' ')}</td>
                    <td className="px-6 py-4 font-medium text-dcu-slate-800 dark:text-dcu-slate-100">{y}</td>
                  </tr>
                );
              })}
              {filteredCycles.length === 0 && (
                <tr><td colSpan={8} className="px-6 py-12 text-center text-dcu-slate-500 dark:text-dcu-slate-400">No drum cycles found matching the selected criteria.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        <Pagination
          page={safePage}
          totalPages={totalPages}
          totalItems={filteredCycles.length}
          pageSize={PAGE_SIZE}
          itemLabel="drum cycles"
          onPageChange={setPage}
        />
      </div>

      {activeCycle && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-white/70 dark:bg-dcu-slate-900 backdrop-blur-[2px]" onClick={() => setActiveCycleId(null)}>
          <div role="dialog" aria-modal="true" className="bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-200 dark:border-dcu-slate-700 shadow-[0_20px_60px_-15px_rgba(0,0,0,0.15)] relative w-full max-w-2xl flex flex-col max-h-full overflow-hidden pointer-events-auto animate-fade-in-content ring-1 ring-black/5" onClick={(e) => e.stopPropagation()}>
            <div className="px-6 py-4 border-b border-dcu-slate-100 dark:border-dcu-slate-800 flex justify-between items-center bg-dcu-slate-50 dark:bg-dcu-slate-800 shrink-0">
              <div>
                <h2 className="text-sm font-bold text-dcu-slate-800 dark:text-dcu-slate-100 uppercase tracking-widest flex items-center gap-2">
                  <Activity size={16} className="text-dcu-steel-500" /> Cycle Detail
                </h2>
                <p className="text-xs text-dcu-slate-500 dark:text-dcu-slate-400 font-mono mt-0.5">{stripUnitPrefix(activeCycle.cycle_id)}</p>
              </div>
              <button onClick={() => setActiveCycleId(null)} className="p-1 hover:bg-dcu-slate-200 hover:dark:bg-dcu-slate-700 rounded-md text-dcu-slate-500 dark:text-dcu-slate-400 transition-colors">
                <XCircle size={18} />
              </button>
            </div>

            <div className="p-6 overflow-y-auto flex-1 space-y-5">
              {activeCycle.status === 'Running' && (
                <div>
                  <h3 className="text-xs font-semibold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider mb-3">Cycle Status</h3>
                  <div className="space-y-2 text-sm">
                    <div className="flex justify-between"><span className="text-dcu-slate-500 dark:text-dcu-slate-400">Drum</span><span className="font-medium text-dcu-slate-800 dark:text-dcu-slate-100">{stripUnitPrefix(activeCycle.drum_id)}</span></div>
                    <div className="flex justify-between items-center">
                      <span className="text-dcu-slate-500 dark:text-dcu-slate-400">Status</span>
                      <span className={`px-2 py-1 rounded-full text-xs font-medium ${STATUS_STYLES[activeCycle.status] ?? 'bg-dcu-slate-100 dark:bg-dcu-slate-800 text-dcu-slate-700 dark:text-dcu-slate-200'}`}>{activeCycle.status}</span>
                    </div>
                    <div className="flex justify-between"><span className="text-dcu-slate-500 dark:text-dcu-slate-400">Current phase</span><span className="font-medium text-dcu-slate-800 dark:text-dcu-slate-100 capitalize">{activeCycle.phase.replace('_', ' ')}</span></div>
                    <div className="flex justify-between"><span className="text-dcu-slate-500 dark:text-dcu-slate-400">Elapsed / target</span><span className="font-medium text-dcu-slate-800 dark:text-dcu-slate-100">{activeCycle.elapsed_minutes} / {activeCycle.target_duration_minutes} min</span></div>
                    <div className="flex justify-between"><span className="text-dcu-slate-500 dark:text-dcu-slate-400">Started</span><span className="font-medium text-dcu-slate-800 dark:text-dcu-slate-100">{formatDateTime(activeCycle.started_at)}</span></div>
                  </div>
                </div>
              )}

              {activeCycle.status === 'Completed' && (
                <div>
                  <h3 className="text-xs font-semibold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider mb-3">Cycle Outcome</h3>
                  <div className="grid grid-cols-2 gap-4">
                    <KpiCard label="Coke Yield" value={yieldPct != null ? `${yieldPct.toFixed(1)}%` : '—'} icon={<Activity className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />} color="bg-emerald-50 dark:bg-emerald-900/30" onClick={() => setActiveKPIId('cokeYield')} hint="Click for details" />
                    <KpiCard label="Fresh Feed Processed" value={activeCycle.fresh_feed_processed_tons != null ? `${activeCycle.fresh_feed_processed_tons.toFixed(1)} t` : '—'} icon={<Package className="h-5 w-5 text-dcu-slate-500 dark:text-dcu-slate-400" />} color="bg-dcu-slate-50 dark:bg-dcu-slate-800" />
                    <KpiCard label="Coke Produced" value={activeCycle.coke_produced_tons != null ? `${activeCycle.coke_produced_tons.toFixed(1)} t` : '—'} icon={<Package className="h-5 w-5 text-dcu-slate-500 dark:text-dcu-slate-400" />} color="bg-dcu-slate-50 dark:bg-dcu-slate-800" />
                    <KpiCard label="Cycle Time" value={cycleHours != null ? `${cycleHours.toFixed(1)} hrs` : '—'} icon={<Clock className="h-5 w-5 text-dcu-steel-600 dark:text-dcu-steel-400" />} color="bg-dcu-steel-50 dark:bg-dcu-steel-900/30" onClick={() => setActiveKPIId('drumCycleTime')} hint="Click for details" />
                  </div>
                </div>
              )}

              {activeDetail?.lab_result && (
                <div>
                  <h3 className="text-xs font-semibold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider mb-3">Simulated Lab Result</h3>
                  <div className="grid grid-cols-2 gap-4">
                    <KpiCard label="Sulphur" value={`${activeDetail.lab_result.sulphur_pct.toFixed(2)}%`} icon={<FlaskConical className="h-5 w-5 text-dcu-red-600 dark:text-dcu-red-400" />} color="bg-dcu-red-50 dark:bg-dcu-red-900/30" />
                    <KpiCard label="VCM" value={`${activeDetail.lab_result.vcm_pct.toFixed(2)}%`} icon={<FlaskConical className="h-5 w-5 text-dcu-red-600 dark:text-dcu-red-400" />} color="bg-dcu-red-50 dark:bg-dcu-red-900/30" />
                    <KpiCard label="Metals" value={`${activeDetail.lab_result.metals_ppm.toFixed(0)} ppm`} icon={<FlaskConical className="h-5 w-5 text-dcu-red-600 dark:text-dcu-red-400" />} color="bg-dcu-red-50 dark:bg-dcu-red-900/30" />
                    <KpiCard label="Spec Compliance" value={activeDetail.lab_result.off_spec ? 'Off-Spec' : 'On-Spec'} icon={<FlaskConical className="h-5 w-5 text-dcu-red-600 dark:text-dcu-red-400" />} color="bg-dcu-red-50 dark:bg-dcu-red-900/30" onClick={() => setActiveKPIId('cokeOffSpecRate')} hint="Click for details" />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}

      {showCompare && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-white/70 dark:bg-dcu-slate-900 backdrop-blur-[2px]" onClick={closeCompare}>
          <div role="dialog" aria-modal="true" className="bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-200 dark:border-dcu-slate-700 shadow-[0_20px_60px_-15px_rgba(0,0,0,0.15)] relative w-full max-w-5xl flex flex-col max-h-full overflow-hidden pointer-events-auto animate-fade-in-content ring-1 ring-black/5" onClick={(e) => e.stopPropagation()}>
            <div className="px-6 py-4 border-b border-dcu-slate-100 dark:border-dcu-slate-800 flex justify-between items-center bg-dcu-slate-50 dark:bg-dcu-slate-800 shrink-0">
              <h2 className="text-sm font-bold text-dcu-slate-800 dark:text-dcu-slate-100 uppercase tracking-widest flex items-center gap-2">
                <GitCompare size={16} className="text-dcu-steel-500" /> Compare Cycles
              </h2>
              <button onClick={closeCompare} className="p-1 hover:bg-dcu-slate-200 hover:dark:bg-dcu-slate-700 rounded-md text-dcu-slate-500 dark:text-dcu-slate-400 transition-colors">
                <XCircle size={18} />
              </button>
            </div>

            <div className="p-6 overflow-auto flex-1 space-y-6">
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-dcu-slate-100 dark:divide-dcu-slate-800 text-sm">
                  <thead>
                    <tr className="text-left text-xs font-semibold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider">
                      <th className="py-2.5 pr-4">Metric</th>
                      {compareCycles.map((c, idx) => (
                        <th key={c.cycle_id} className="py-2.5 px-4 font-mono" style={{ color: COMPARE_COLORS[idx] }}>{stripUnitPrefix(c.cycle_id)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-dcu-slate-50 dark:divide-dcu-slate-800 text-dcu-slate-700 dark:text-dcu-slate-200">
                    {([
                      ['Drum', (c: DcuCycle) => stripUnitPrefix(c.drum_id)],
                      ['Status', (c: DcuCycle) => (
                        <span className={`px-2 py-1 rounded-full text-xs font-medium ${STATUS_STYLES[c.status] ?? 'bg-dcu-slate-100 dark:bg-dcu-slate-800 text-dcu-slate-700 dark:text-dcu-slate-200'}`}>{c.status}</span>
                      )],
                      ['Fault Label', (c: DcuCycle) => (
                        <span className={`px-2 py-1 rounded-full text-xs font-medium ${FAULT_STYLES[c.fault_label] ?? DEFAULT_FAULT_STYLE}`}>{c.fault_label}</span>
                      )],
                      ['Started', (c: DcuCycle) => formatDateTime(c.started_at)],
                      ['Cycle Duration', (c: DcuCycle) => {
                        const { durationHrs } = cycleOutcome(c);
                        return durationHrs != null ? `${durationHrs.toFixed(1)} hrs` : 'In progress';
                      }],
                      ['Coke Yield', (c: DcuCycle) => {
                        const { yieldPct: y } = cycleOutcome(c);
                        return y != null ? `${y.toFixed(1)}%` : '—';
                      }],
                      ['Fresh Feed Processed', (c: DcuCycle) => c.fresh_feed_processed_tons != null ? `${c.fresh_feed_processed_tons.toFixed(1)} t` : '—'],
                      ['Coke Produced', (c: DcuCycle) => c.coke_produced_tons != null ? `${c.coke_produced_tons.toFixed(1)} t` : '—'],
                      ['Sulphur', (c: DcuCycle) => compareDetails[c.cycle_id]?.lab_result ? `${compareDetails[c.cycle_id].lab_result!.sulphur_pct.toFixed(2)}%` : (compareDetails[c.cycle_id] ? '—' : '…')],
                      ['VCM', (c: DcuCycle) => compareDetails[c.cycle_id]?.lab_result ? `${compareDetails[c.cycle_id].lab_result!.vcm_pct.toFixed(2)}%` : (compareDetails[c.cycle_id] ? '—' : '…')],
                      ['Metals', (c: DcuCycle) => compareDetails[c.cycle_id]?.lab_result ? `${compareDetails[c.cycle_id].lab_result!.metals_ppm.toFixed(0)} ppm` : (compareDetails[c.cycle_id] ? '—' : '…')],
                      ['Spec Compliance', (c: DcuCycle) => {
                        const lab = compareDetails[c.cycle_id]?.lab_result;
                        if (!compareDetails[c.cycle_id]) return '…';
                        return lab ? (lab.off_spec ? 'Off-Spec' : 'On-Spec') : '—';
                      }],
                    ] as [string, (c: DcuCycle) => ReactNode][]).map(([label, render]) => (
                      <tr key={label} className="hover:bg-dcu-slate-50/50 hover:dark:bg-dcu-slate-800">
                        <td className="py-3 pr-4 font-medium text-dcu-slate-800 dark:text-dcu-slate-100 whitespace-nowrap">{label}</td>
                        {compareCycles.map((c) => (
                          <td key={c.cycle_id} className="py-3 px-4">{render(c)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {compareCycles.length === 0 && (
                  <p className="text-center text-dcu-slate-500 dark:text-dcu-slate-400 py-8">Select 2–4 completed cycles to compare.</p>
                )}
              </div>

              {compareCycles.length >= 2 && (
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="text-xs font-semibold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider">Telemetry Trend</h3>
                    <DcuSelect
                      size="sm"
                      value={compareParamKey}
                      onChange={setCompareParamKey}
                      options={paramConfig.map((p) => ({ value: p.key, label: p.label }))}
                    />
                  </div>
                  <div className="h-72">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={compareChartData} margin={{ top: 5, right: 10, left: -20, bottom: 5 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={chart.grid} />
                        <XAxis dataKey="elapsed_minutes" stroke={chart.axis} fontSize={12} tickMargin={10} minTickGap={20} label={{ value: 'Elapsed minutes', position: 'insideBottom', offset: -3, fontSize: 11 }} />
                        <YAxis stroke={chart.axis} fontSize={12} tickFormatter={(val) => (typeof val === 'number' ? val.toFixed(1) : val)} />
                        <Tooltip contentStyle={{ borderRadius: '8px', backgroundColor: chart.tooltipBg, border: `1px solid ${chart.tooltipBorder}`, color: chart.tooltipText, boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }} labelStyle={{ color: chart.tooltipText }} />
                        <Legend verticalAlign="top" height={36} wrapperStyle={{ fontSize: '12px', paddingBottom: '10px', color: chart.legendText }} />
                        {compareCycles.map((c, idx) => (
                          <Line
                            key={c.cycle_id}
                            type="monotone"
                            dataKey={c.cycle_id}
                            name={`${stripUnitPrefix(c.cycle_id)} ${compareParamCfg?.label ?? ''}`}
                            stroke={COMPARE_COLORS[idx]}
                            strokeWidth={2.5}
                            dot={false}
                            connectNulls
                          />
                        ))}
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}

      {activeKPIId && DCU_KPI_DEFINITIONS[activeKPIId] && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 sm:p-6 pointer-events-none bg-transparent backdrop-blur-[2px]">
          <div className="pointer-events-auto">
            <KPIInfoModal
              theme="dcu"
              kpiDefinition={DCU_KPI_DEFINITIONS[activeKPIId]}
              currentValue={
                activeKPIId === 'cokeYield' && yieldPct != null ? `${yieldPct.toFixed(1)}%` :
                activeKPIId === 'drumCycleTime' && cycleHours != null ? `${cycleHours.toFixed(1)} hrs` :
                activeKPIId === 'cokeOffSpecRate' && activeDetail?.lab_result ? (activeDetail.lab_result.off_spec ? 'Off-Spec' : 'On-Spec') :
                undefined
              }
              onClose={() => setActiveKPIId(null)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
