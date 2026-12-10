import { useEffect, useState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { fetchDcuAiMode, setDcuAiMode, type DcuAiMode } from '../lib/dcuApi';

// DCU's OWN AI Analysis Mode switch (backend/app/dcu/ai_mode.py) - mirrors
// Pharma's exact toggle (same two places it appears: Process Monitoring and
// the KPI page), but reads/writes DCU's own independent mode, never
// Pharma's. Static (default) uses deterministic template reasoning for DCU
// alert explanations, no LLM calls; Agent LLM Mode calls Azure OpenAI for
// likely_root_cause/recommended_action/urgency/operational_impact.
export function DcuAiModeToggle() {
  const [mode, setMode] = useState<DcuAiMode['mode']>('static');
  const [updating, setUpdating] = useState(false);

  useEffect(() => {
    fetchDcuAiMode().then((r) => setMode(r.mode)).catch(() => {});
  }, []);

  const handleToggle = () => {
    const next = mode === 'static' ? 'agent_llm' : 'static';
    setUpdating(true);
    setDcuAiMode(next)
      .then((r) => setMode(r.mode))
      .catch(() => {})
      .finally(() => setUpdating(false));
  };

  return (
    <div className="flex flex-col items-end">
      <span className="text-2xs font-bold text-dcu-slate-400 dark:text-dcu-slate-500 uppercase tracking-wider mb-1">AI Analysis Mode</span>
      <div className="flex items-center gap-2">
        <span className={`text-xs font-semibold transition-colors ${mode === 'static' ? 'text-dcu-slate-700 dark:text-dcu-slate-200' : 'text-dcu-slate-400 dark:text-dcu-slate-500'}`}>Static</span>
        <button
          type="button"
          role="switch"
          aria-checked={mode === 'agent_llm'}
          onClick={handleToggle}
          disabled={updating}
          title={mode === 'static'
            ? 'Static: deterministic template reasoning, no LLM calls. Click to turn on Agent LLM Mode.'
            : 'Agent LLM Mode: real AI agent reasoning. Click to turn off.'}
          className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors disabled:opacity-50 disabled:cursor-wait ${
            mode === 'agent_llm'
              ? 'bg-dcu-steel-600 dark:bg-dcu-steel-500'
              : 'bg-dcu-slate-300 dark:bg-dcu-slate-600 dark:border dark:border-white'
          }`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
              mode === 'agent_llm' ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
        <span className={`text-xs font-semibold transition-colors flex items-center gap-1 ${mode === 'agent_llm' ? 'text-dcu-slate-900 dark:text-dcu-slate-50' : 'text-dcu-slate-400 dark:text-dcu-slate-500'}`}>
          {updating ? <Loader2 size={10} className="animate-spin" /> : mode === 'agent_llm' && <Sparkles size={10} />}
          Agent
        </span>
      </div>
    </div>
  );
}
