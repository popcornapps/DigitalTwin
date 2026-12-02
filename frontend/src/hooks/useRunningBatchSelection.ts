import { useEffect, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { useSearchParams } from 'react-router-dom';
import { fetchRunningBatches } from '../lib/api';
import type { RunningBatchSummary } from '../lib/api';

// Shared running-batch selection logic for the live pages (Process
// Monitoring and KPI Prediction & Deviation). Both pages select a running
// batch the same way - URL `?batch=` param backed by a localStorage
// fallback - and both load the running-batch list on mount identically.
// The only thing that differs is the localStorage key, which is passed in.

// Picks which batch should be selected: the URL's own `batch` param first
// (an explicit/shareable choice), then the last one persisted to
// localStorage, then the first RUNNING batch (never a Completed/Stopped
// one, unlike the old data[0] default) - only if none of those are still a
// real batch in the current list.
export function pickDefaultBatchId(
  data: RunningBatchSummary[],
  urlBatchId: string | null,
  storageKey: string,
): string | null {
  const storedBatchId = localStorage.getItem(storageKey);
  for (const candidate of [urlBatchId, storedBatchId]) {
    if (candidate && data.some((b) => b.running_batch_id === candidate)) return candidate;
  }
  const running = data.find((b) => b.status === 'Running');
  if (running) return running.running_batch_id;
  return data.length > 0 ? data[0].running_batch_id : null;
}

export interface RunningBatchSelection {
  runningBatches: RunningBatchSummary[];
  setRunningBatches: Dispatch<SetStateAction<RunningBatchSummary[]>>;
  runningBatchesLoading: boolean;
  runningBatchesError: string | null;
  setRunningBatchesError: Dispatch<SetStateAction<string | null>>;
  selectedRunningBatchId: string | null;
  setSelectedRunningBatchId: (id: string | null) => void;
  selectedRunningBatch: RunningBatchSummary | null;
}

// `storageKey` is the localStorage backstop for the URL param: navigating to
// a DIFFERENT page (e.g. via the sidebar) and back starts that page's URL
// fresh with no ?batch= at all - the query string doesn't travel with you the
// way it does on a plain same-page refresh. localStorage does survive that,
// so it's consulted as a second choice right after the URL, before falling
// back to picking a batch from scratch. Each page passes its own key so the
// two pages don't clobber each other's last selection.
export function useRunningBatchSelection(storageKey: string): RunningBatchSelection {
  const [runningBatches, setRunningBatches] = useState<RunningBatchSummary[]>([]);
  const [runningBatchesLoading, setRunningBatchesLoading] = useState(true);
  const [runningBatchesError, setRunningBatchesError] = useState<string | null>(null);

  // Selected batch lives in the URL (?batch=...), not local state - survives
  // a page refresh and is restored on revisit, instead of resetting to
  // whatever the mount effect below happens to pick first.
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedRunningBatchId = searchParams.get('batch');
  const setSelectedRunningBatchId = (id: string | null) => {
    if (id) localStorage.setItem(storageKey, id);
    else localStorage.removeItem(storageKey);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (id) next.set('batch', id);
        else next.delete('batch');
        return next;
      },
      { replace: true },
    );
  };

  const selectedRunningBatch = runningBatches.find((b) => b.running_batch_id === selectedRunningBatchId) ?? null;

  // Running batches list - fetched on mount. The telemetry/prediction polls in
  // each page refresh status afterwards (e.g. a batch completing) in the
  // selector.
  useEffect(() => {
    let cancelled = false;
    setRunningBatchesLoading(true);
    setRunningBatchesError(null);
    fetchRunningBatches()
      .then((data) => {
        if (cancelled) return;
        // Completed/Stopped batches belong in Batch Explorer, not these
        // live-telemetry selectors - matches each page's own stated scope.
        const running = data.filter((b) => b.status === 'Running');
        setRunningBatches(running);
        const defaultId = pickDefaultBatchId(running, searchParams.get('batch'), storageKey);
        if (defaultId !== searchParams.get('batch')) setSelectedRunningBatchId(defaultId);
      })
      .catch((err) => {
        if (!cancelled) setRunningBatchesError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setRunningBatchesLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    runningBatches,
    setRunningBatches,
    runningBatchesLoading,
    runningBatchesError,
    setRunningBatchesError,
    selectedRunningBatchId,
    setSelectedRunningBatchId,
    selectedRunningBatch,
  };
}
