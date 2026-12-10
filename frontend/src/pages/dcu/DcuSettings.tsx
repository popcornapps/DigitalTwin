// DCU Settings - mirrors Pharma's Settings.tsx in both spirit AND, now,
// mechanics: "Create New DCU" below is the direct DCU equivalent of Pharma's
// "Create a Running Batch" - a brand-new, fully independent unit (own
// furnace/fractionator/2 drums/telemetry/cycles/alerts/KPIs/ML predictions),
// auto-assigned the next 'DCU-N' id (see app.dcu.registry.DcuRegistry.
// create_unit). Unlike a Pharma batch, a DCU unit never "completes" on its
// own, so a manually-created one is recorded in dcu_units and restored
// across a backend restart instead of being purely in-memory/ephemeral.
//
// "Force Next-Cycle Fault" (unchanged) stays the DCU equivalent of Pharma's
// scenario-profile picker, just applied to an EXISTING drum's next cycle
// instead of only at creation time - since DCU drums already auto-restart
// forever, there's no "nothing running" gap the way Pharma's batch pool has.
import { useEffect, useState } from 'react';
import { Loader2, Zap, Plus, Trash2, Factory } from 'lucide-react';
import {
  fetchDcuEntities, fetchDcuForceableFaults, forceDcuNextFault, fetchDcuUnitsDetail, createDcuUnit, deleteDcuUnit,
  type DcuEntity, type DcuUnitDetail,
} from '../../lib/dcuApi';
import { stripUnitPrefix } from '../../lib/dcuFormat';
import { DcuSelect } from '../../components/DcuSelect';

export default function DcuSettings() {
  const [drums, setDrums] = useState<DcuEntity[]>([]);
  const [faults, setFaults] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [units, setUnits] = useState<DcuUnitDetail[]>([]);
  const [unitsLoading, setUnitsLoading] = useState(true);

  const [drumAFault, setDrumAFault] = useState('');
  const [drumBFault, setDrumBFault] = useState('');
  const [creatingUnit, setCreatingUnit] = useState(false);
  const [createUnitError, setCreateUnitError] = useState<string | null>(null);
  const [createUnitConfirmation, setCreateUnitConfirmation] = useState<string | null>(null);

  const [confirmDeleteUnitId, setConfirmDeleteUnitId] = useState<string | null>(null);
  const [deletingUnitId, setDeletingUnitId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [selectedDrumId, setSelectedDrumId] = useState('');
  const [selectedFault, setSelectedFault] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);

  const loadDrums = () => {
    fetchDcuEntities()
      .then((entities) => {
        const drumEntities = entities.filter((e) => e.kind === 'drum');
        setDrums(drumEntities);
        setSelectedDrumId((prev) => prev || drumEntities[0]?.entity_id || '');
        setLoadError(null);
      })
      .catch((err) => setLoadError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  };

  const loadUnits = () => {
    fetchDcuUnitsDetail()
      .then(setUnits)
      .catch(() => {})
      .finally(() => setUnitsLoading(false));
  };

  useEffect(() => {
    loadDrums();
    loadUnits();
    fetchDcuForceableFaults()
      .then((data) => {
        setFaults(data);
        setSelectedFault((prev) => prev || data[0] || '');
      })
      .catch(() => {});
    const interval = setInterval(() => { loadDrums(); loadUnits(); }, 5000);
    return () => clearInterval(interval);
  }, []);

  const handleCreateUnit = () => {
    setCreatingUnit(true);
    setCreateUnitError(null);
    setCreateUnitConfirmation(null);
    createDcuUnit(drumAFault || undefined, drumBFault || undefined)
      .then((res) => {
        setCreateUnitConfirmation(`${res.unit_id} created - Furnace-01, Fractionator-01, Drum-A, and Drum-B are now running independently.`);
        setDrumAFault('');
        setDrumBFault('');
        loadDrums();
        loadUnits();
      })
      .catch((err) => setCreateUnitError(err instanceof Error ? err.message : String(err)))
      .finally(() => setCreatingUnit(false));
  };

  const handleDeleteUnit = (unitId: string) => {
    if (confirmDeleteUnitId !== unitId) {
      setConfirmDeleteUnitId(unitId);
      return;
    }
    setDeletingUnitId(unitId);
    setDeleteError(null);
    deleteDcuUnit(unitId)
      .then(() => {
        loadDrums();
        loadUnits();
      })
      .catch((err) => setDeleteError(err instanceof Error ? err.message : String(err)))
      .finally(() => {
        setDeletingUnitId(null);
        setConfirmDeleteUnitId(null);
      });
  };

  const handleForceFault = () => {
    if (!selectedDrumId || !selectedFault) return;
    setSubmitting(true);
    setSubmitError(null);
    setConfirmation(null);
    forceDcuNextFault(selectedDrumId, selectedFault)
      .then((res) => {
        setConfirmation(`"${res.forced_fault}" will be applied to ${stripUnitPrefix(res.drum_id)}'s next cycle.`);
      })
      .catch((err) => setSubmitError(err instanceof Error ? err.message : String(err)))
      .finally(() => setSubmitting(false));
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold font-dcuDisplay text-dcu-slate-900 dark:text-dcu-slate-50">DCU Settings</h1>
        <p className="text-sm text-dcu-slate-500 dark:text-dcu-slate-400 mt-1">
          Create a new DCU, or force a specific fault onto an existing drum's next cycle - for testing Process Monitoring, KPIs, and the Alert Inbox against a known scenario.
        </p>
      </div>

      <div className="bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-200 dark:border-dcu-slate-700 p-6 space-y-4">
        <h2 className="text-sm font-bold text-dcu-slate-700 dark:text-dcu-slate-200 flex items-center gap-2">
          <Plus size={16} className="text-dcu-steel-600 dark:text-dcu-steel-400" /> Create New DCU
        </h2>
        <p className="text-xs text-dcu-slate-500 dark:text-dcu-slate-400">
          Spins up a brand-new, fully independent DCU - its own Furnace-01, Fractionator-01, Drum-A, and Drum-B, with their own telemetry, cycles, alerts, KPIs, and ML predictions. Auto-assigned the next unit ID.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="text-xs font-semibold text-dcu-slate-500 dark:text-dcu-slate-400 block mb-1">Drum-A Starting Fault</label>
            <DcuSelect
              className="w-full"
              value={drumAFault}
              onChange={setDrumAFault}
              options={[{ value: '', label: 'Auto (random)' }, ...faults.map((f) => ({ value: f, label: f }))]}
            />
          </div>
          <div>
            <label className="text-xs font-semibold text-dcu-slate-500 dark:text-dcu-slate-400 block mb-1">Drum-B Starting Fault</label>
            <DcuSelect
              className="w-full"
              value={drumBFault}
              onChange={setDrumBFault}
              options={[{ value: '', label: 'Auto (random)' }, ...faults.map((f) => ({ value: f, label: f }))]}
            />
          </div>
        </div>

        {createUnitError && <p className="text-xs text-dcu-red-600 dark:text-dcu-red-400">{createUnitError}</p>}
        {createUnitConfirmation && <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">{createUnitConfirmation}</p>}

        <button
          onClick={handleCreateUnit}
          disabled={creatingUnit}
          className="flex items-center gap-2 px-4 py-2 rounded-md text-sm font-semibold text-white bg-dcu-steel-600 hover:bg-dcu-steel-700 transition-colors disabled:opacity-50 disabled:cursor-wait"
        >
          {creatingUnit ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
          Create DCU
        </button>
      </div>

      <div className="bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-200 dark:border-dcu-slate-700 p-6">
        <h2 className="text-sm font-bold text-dcu-slate-700 dark:text-dcu-slate-200 mb-1 flex items-center gap-2">
          <Factory size={16} className="text-dcu-slate-400 dark:text-dcu-slate-500" /> Manage DCU Units
        </h2>
        <p className="text-xs text-dcu-slate-500 dark:text-dcu-slate-400 mb-4">
          Units created here can be deleted (click Delete twice to confirm). Auto-seeded units (DCU-1, DCU-2) are protected.
        </p>
        {deleteError && <p className="text-xs text-dcu-red-600 dark:text-dcu-red-400 mb-3">{deleteError}</p>}
        {unitsLoading ? (
          <p className="text-sm text-dcu-slate-500 dark:text-dcu-slate-400">Loading...</p>
        ) : units.length === 0 ? (
          <p className="text-sm text-dcu-slate-500 dark:text-dcu-slate-400">No units found.</p>
        ) : (
          <div className="space-y-2">
            {units.map((u) => (
              <div key={u.unit_id} className="flex items-center justify-between flex-wrap gap-y-2 border border-dcu-slate-100 dark:border-dcu-slate-800 rounded-lg px-4 py-3">
                <div className="flex items-center gap-3 flex-wrap min-w-0">
                  <span className="text-sm font-semibold text-dcu-slate-800 dark:text-dcu-slate-100">{u.unit_id}</span>
                  <span className={`px-2 py-0.5 rounded-full text-2xs font-bold border shrink-0 ${
                    u.source === 'auto' ? 'bg-dcu-slate-100 dark:bg-dcu-slate-800 text-dcu-slate-600 dark:text-dcu-slate-400 border-dcu-slate-200 dark:border-dcu-slate-700' : 'bg-dcu-steel-50 dark:bg-dcu-steel-900/30 text-dcu-steel-700 dark:text-dcu-steel-400 border-dcu-steel-100 dark:border-dcu-steel-800'
                  }`}>
                    {u.source === 'auto' ? 'Auto-seeded' : 'Manually created'}
                  </span>
                </div>
                {u.source === 'manual' && (
                  <button
                    onClick={() => handleDeleteUnit(u.unit_id)}
                    disabled={deletingUnitId === u.unit_id}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold border transition-colors disabled:opacity-50 shrink-0 ${
                      confirmDeleteUnitId === u.unit_id
                        ? 'text-white bg-dcu-red-600 border-dcu-red-600 hover:bg-dcu-red-700'
                        : 'text-dcu-red-600 dark:text-dcu-red-400 border-dcu-red-200 dark:border-dcu-red-800 bg-dcu-red-50 dark:bg-dcu-red-900/30 hover:bg-dcu-red-100 hover:dark:bg-dcu-red-900/40'
                    }`}
                  >
                    <Trash2 size={12} /> {confirmDeleteUnitId === u.unit_id ? 'Confirm Delete?' : 'Delete'}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-200 dark:border-dcu-slate-700 p-6 space-y-4">
        <h2 className="text-sm font-bold text-dcu-slate-700 dark:text-dcu-slate-200 flex items-center gap-2">
          <Zap size={16} className="text-dcu-steel-600 dark:text-dcu-steel-400" /> Force Next-Cycle Fault
        </h2>

        {loading ? (
          <p className="text-sm text-dcu-slate-500 dark:text-dcu-slate-400 flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> Loading drums...</p>
        ) : loadError ? (
          <p className="text-sm text-dcu-red-600 dark:text-dcu-red-400">{loadError}</p>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="text-xs font-semibold text-dcu-slate-500 dark:text-dcu-slate-400 block mb-1">Drum</label>
                <DcuSelect
                  className="w-full"
                  value={selectedDrumId}
                  onChange={setSelectedDrumId}
                  groups={Object.entries(
                    drums.reduce<Record<string, DcuEntity[]>>((groups, d) => {
                      (groups[d.unit_id ?? ''] ??= []).push(d);
                      return groups;
                    }, {}),
                  ).map(([unitId, unitDrums]) => ({
                    label: unitId,
                    options: unitDrums.map((d) => ({ value: d.entity_id, label: stripUnitPrefix(d.entity_id) })),
                  }))}
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-dcu-slate-500 dark:text-dcu-slate-400 block mb-1">Fault to Force</label>
                <DcuSelect
                  className="w-full"
                  value={selectedFault}
                  onChange={setSelectedFault}
                  options={faults.map((f) => ({ value: f, label: f }))}
                />
              </div>
            </div>

            {submitError && <p className="text-xs text-dcu-red-600 dark:text-dcu-red-400">{submitError}</p>}
            {confirmation && <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">{confirmation}</p>}

            <button
              onClick={handleForceFault}
              disabled={submitting || !selectedDrumId || !selectedFault}
              className="flex items-center gap-2 px-4 py-2 rounded-md text-sm font-semibold text-white bg-dcu-steel-600 hover:bg-dcu-steel-700 transition-colors disabled:opacity-50 disabled:cursor-wait"
            >
              {submitting ? <Loader2 size={14} className="animate-spin" /> : <Zap size={14} />}
              Force Fault on Next Cycle
            </button>
          </>
        )}
      </div>

      <div className="bg-white dark:bg-dcu-slate-900 rounded-dcu-card border border-dcu-slate-200 dark:border-dcu-slate-700 p-6">
        <h2 className="text-sm font-bold text-dcu-slate-700 dark:text-dcu-slate-200 mb-4">Current Drum Cycles</h2>
        {drums.length === 0 ? (
          <p className="text-sm text-dcu-slate-500 dark:text-dcu-slate-400">No drums found.</p>
        ) : (
          <div className="space-y-2">
            {drums.map((d) => (
              <div key={d.entity_id} className="flex items-center justify-between flex-wrap gap-y-2 border border-dcu-slate-100 dark:border-dcu-slate-800 rounded-lg px-4 py-3">
                <div className="flex items-center gap-3 flex-wrap min-w-0">
                  <span className="text-sm font-semibold text-dcu-slate-800 dark:text-dcu-slate-100 truncate">{d.unit_id} · {stripUnitPrefix(d.entity_id)}</span>
                  <span className="px-2 py-0.5 rounded-full text-2xs font-bold border border-dcu-slate-200 dark:border-dcu-slate-700 bg-dcu-slate-50 dark:bg-dcu-slate-800 text-dcu-slate-600 dark:text-dcu-slate-400 shrink-0">
                    {d.phase.replace('_', ' ')}
                  </span>
                  <span className="text-xs text-dcu-slate-500 dark:text-dcu-slate-400 shrink-0">Current cycle fault: {d.fault_label ?? '—'}</span>
                </div>
                <span className="text-xs text-dcu-slate-400 dark:text-dcu-slate-500 shrink-0">{d.elapsed_minutes} / {d.target_duration_minutes} min</span>
              </div>
            ))}
          </div>
        )}
        <p className="text-2xs text-dcu-slate-400 dark:text-dcu-slate-500 mt-3">
          A forced fault only applies once this drum's CURRENT cycle finishes and the next one begins - it never interrupts a cycle already in progress.
        </p>
      </div>
    </div>
  );
}
