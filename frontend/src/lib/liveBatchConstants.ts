// Shared constants and style maps for the live running-batch pages
// (Process Monitoring and KPI Prediction & Deviation). These are identical
// across both pages, so they live here to stay in sync.

export const LIVE_POLL_INTERVAL_MS = 3000;

export type Status = 'normal' | 'warning' | 'critical';

export const CONFIDENCE_STYLE: Record<string, string> = {
  High: 'text-emerald-700 dark:text-emerald-400',
  Medium: 'text-amber-700 dark:text-amber-400',
  Low: 'text-gray-500 dark:text-gray-400',
};

// Urgency is the LLM reasoning layer's operational-priority call (Azure
// OpenAI, synthesized from the deterministic evidence) - most-to-least
// urgent, styled to read at a glance. Shared so Process Monitoring's Agent
// Assessment panel and the KPI prediction page stay visually consistent,
// since it's the same reasoning-layer pattern (app.live.llm_agent's
// URGENCY_LEVELS), just for KPIs vs. parameters.
export const URGENCY_STYLE: Record<string, string> = {
  'Immediate Action Required': 'bg-red-600 text-white',
  'Action Recommended Soon': 'bg-amber-500 text-white',
  'Monitor Closely': 'bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300',
  'Informational Only': 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400',
};

// DCU's own copy of the two maps above, same vocabulary/keys, Accellor
// dcu-* tokens instead of Pharma's plain Tailwind colors - kept as a
// separate export (not a fork of this file) so Pharma's ProcessMonitoring/
// KpiDeviationPrediction imports above are completely unaffected.
export const DCU_CONFIDENCE_STYLE: Record<string, string> = {
  High: 'text-emerald-700 dark:text-emerald-400',
  Medium: 'text-dcu-amber-700 dark:text-dcu-amber-400',
  Low: 'text-dcu-slate-500 dark:text-dcu-slate-400',
};

export const DCU_URGENCY_STYLE: Record<string, string> = {
  'Immediate Action Required': 'bg-dcu-red-600 text-white',
  'Action Recommended Soon': 'bg-dcu-amber-500 text-white',
  'Monitor Closely': 'bg-dcu-amber-100 dark:bg-dcu-amber-900/40 text-dcu-amber-800 dark:text-dcu-amber-300',
  'Informational Only': 'bg-dcu-slate-100 dark:bg-dcu-slate-800 text-dcu-slate-600 dark:text-dcu-slate-400',
};
