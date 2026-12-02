// Shared constants and style maps for the live running-batch pages
// (Process Monitoring and KPI Prediction & Deviation). These are identical
// across both pages, so they live here to stay in sync.

export const LIVE_POLL_INTERVAL_MS = 3000;

export type Status = 'normal' | 'warning' | 'critical';

export const CONFIDENCE_STYLE: Record<string, string> = {
  High: 'text-emerald-700',
  Medium: 'text-amber-700',
  Low: 'text-gray-500',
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
  'Monitor Closely': 'bg-amber-100 text-amber-800',
  'Informational Only': 'bg-gray-100 text-gray-600',
};
