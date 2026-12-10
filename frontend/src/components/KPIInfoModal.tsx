import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { XCircle } from 'lucide-react';
import type { KPIDefinition } from '../lib/kpiDefinitions';

interface KPIInfoModalProps {
  kpiDefinition: KPIDefinition;
  currentValue?: string;
  // Real per-batch calculation, built by buildCurrentCalculation() - takes
  // priority over kpiDefinition.exampleCalculation whenever a batch is selected,
  // so this shows this batch's actual numbers instead of a generic example.
  currentCalculation?: KPIDefinition['exampleCalculation'];
  // Plant Manager dashboard cards are plant-wide rollups (averages/sums
  // across every batch), not a standard per-batch KPI formula someone would
  // need to audit - hidden there to avoid implying it's an industry-standard
  // calculation. Batch Explorer/Golden Batch still show it.
  hideFormula?: boolean;
  // Dashboard period cards (This Month/Today/Current Shift) are an average
  // across many batches, not a per-batch definition/benchmark someone needs
  // - only the calculation box (which batches, what the average came out to)
  // is relevant there, so this skips the definition paragraph and benchmark
  // section entirely, showing just that one box.
  minimal?: boolean;
  // Opt-in DCU restyle (Accellor design system tokens) - omitted entirely,
  // Pharma's two call sites (GoldenBatch, BatchExplorer) render exactly as
  // before.
  theme?: 'dcu';
  onClose: () => void;
}

export function KPIInfoModal({ kpiDefinition, currentValue, currentCalculation, hideFormula, minimal, theme, onClose }: KPIInfoModalProps) {
  const dcu = theme === 'dcu';

  // Close on Escape - keyboard users can dismiss the dialog without a mouse.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const getCategoryColor = (category: KPIDefinition['category']) => {
    if (dcu) {
      switch (category) {
        case 'efficiency': return 'text-dcu-steel-700 bg-dcu-steel-50 border-dcu-steel-200 dark:text-dcu-steel-400 dark:bg-dcu-steel-900/30 dark:border-dcu-steel-800';
        case 'quality': return 'text-dcu-red-700 bg-dcu-red-50 border-dcu-red-200 dark:text-dcu-red-400 dark:bg-dcu-red-900/30 dark:border-dcu-red-800';
        case 'performance': return 'text-emerald-600 bg-emerald-50 border-emerald-200 dark:text-emerald-400 dark:bg-emerald-900/30 dark:border-emerald-800';
        case 'energy': return 'text-dcu-amber-700 bg-dcu-amber-50 border-dcu-amber-200 dark:text-dcu-amber-400 dark:bg-dcu-amber-900/30 dark:border-dcu-amber-800';
        case 'similarity': return 'text-dcu-steel-700 bg-dcu-steel-100 border-dcu-steel-200 dark:text-dcu-steel-400 dark:bg-dcu-steel-900/40 dark:border-dcu-steel-800';
        default: return 'text-dcu-slate-600 bg-dcu-slate-50 border-dcu-slate-200 dark:text-dcu-slate-400 dark:bg-dcu-slate-800 dark:border-dcu-slate-700';
      }
    }
    switch (category) {
      case 'efficiency': return 'text-indigo-600 bg-indigo-50 border-indigo-200 dark:text-indigo-400 dark:bg-indigo-900/30 dark:border-indigo-800';
      case 'quality': return 'text-rose-600 bg-rose-50 border-rose-200 dark:text-rose-400 dark:bg-rose-900/30 dark:border-rose-800';
      case 'performance': return 'text-emerald-600 bg-emerald-50 border-emerald-200 dark:text-emerald-400 dark:bg-emerald-900/30 dark:border-emerald-800';
      case 'energy': return 'text-orange-600 bg-orange-50 border-orange-200 dark:text-orange-400 dark:bg-orange-900/30 dark:border-orange-800';
      case 'similarity': return 'text-teal-600 bg-teal-50 border-teal-200 dark:text-teal-400 dark:bg-teal-900/30 dark:border-teal-800';
      default: return 'text-gray-600 bg-gray-50 border-gray-200 dark:text-gray-400 dark:bg-gray-800 dark:border-gray-700';
    }
  };

  const calc = currentCalculation ?? kpiDefinition.exampleCalculation;
  const calcLabel = currentCalculation ? 'Current Batch Calculation' : 'Example Calculation';

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-white/70 dark:bg-gray-950/70 backdrop-blur-[2px]" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={kpiDefinition.name} className={`bg-white border shadow-[0_20px_60px_-15px_rgba(0,0,0,0.15)] relative w-full flex flex-col overflow-hidden pointer-events-auto animate-fade-in-content ring-1 ring-black/5 ${dcu ? 'rounded-dcu-card border-dcu-slate-200 dark:bg-dcu-slate-900 dark:border-dcu-slate-700' : 'rounded-2xl border-gray-200 dark:bg-gray-900 dark:border-gray-700'} ${minimal ? 'max-w-xs' : 'max-w-xl max-h-[85vh]'}`} onClick={(e) => e.stopPropagation()}>

        {/* Header */}
        <div className={`border-b flex justify-between items-start shrink-0 ${dcu ? 'border-dcu-slate-100 bg-dcu-slate-50 dark:border-dcu-slate-800 dark:bg-dcu-slate-800' : 'border-gray-100 bg-gray-50 dark:border-gray-800 dark:bg-gray-800'} ${minimal ? 'px-4 py-3' : 'px-5 py-4'}`}>
          <div className="flex-1 min-w-0">
            {!minimal && (
              <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                <span className={`inline-flex px-2.5 py-0.5 rounded-full text-2xs font-bold uppercase tracking-wider border ${getCategoryColor(kpiDefinition.category)}`}>
                  {kpiDefinition.category}
                </span>
                {currentValue && (
                  <span className={`inline-flex px-2.5 py-0.5 rounded-full text-2xs font-bold text-white ${dcu ? 'bg-dcu-slate-900 dark:bg-dcu-slate-700' : 'bg-gray-900 dark:bg-gray-700'}`}>
                    Current: {currentValue}
                  </span>
                )}
              </div>
            )}
            <h2 className={`font-bold leading-tight ${dcu ? 'font-dcuDisplay text-dcu-slate-900 dark:text-dcu-slate-50' : 'text-gray-900 dark:text-gray-100'} ${minimal ? 'text-sm' : 'text-lg'}`}>{kpiDefinition.name}</h2>
          </div>
          <button
            onClick={onClose}
            className={`p-1.5 rounded-lg transition-colors ml-3 shrink-0 ${dcu ? 'hover:bg-dcu-slate-100 text-dcu-slate-500 dark:hover:bg-dcu-slate-700 dark:text-dcu-slate-400' : 'hover:bg-gray-100 text-gray-500 dark:hover:bg-gray-700 dark:text-gray-400'}`}
          >
            <XCircle size={minimal ? 16 : 18} />
          </button>
        </div>

        {/* Content */}
        <div className={`overflow-y-auto flex-1 text-sm ${minimal ? 'p-3' : 'p-5 space-y-4'}`}>

          {/* 1. What is it */}
          {!minimal && <p className={dcu ? 'text-dcu-slate-700 leading-relaxed dark:text-dcu-slate-300' : 'text-gray-700 leading-relaxed dark:text-gray-300'}>{kpiDefinition.definition}</p>}

          {/* 2. Formula */}
          {!hideFormula && !minimal && (
            <div className={`border rounded-lg p-3 ${dcu ? 'bg-dcu-steel-50 border-dcu-steel-100 dark:bg-dcu-steel-900/30 dark:border-dcu-steel-800' : 'bg-indigo-50 border-indigo-100 dark:bg-indigo-900/30 dark:border-indigo-800'}`}>
              <h3 className={`text-2xs font-bold uppercase tracking-widest mb-1.5 ${dcu ? 'text-dcu-steel-700 dark:text-dcu-steel-400' : 'text-indigo-600 dark:text-indigo-400'}`}>Formula</h3>
              <code className={`text-sm font-mono font-semibold block ${dcu ? 'text-dcu-steel-900 dark:text-dcu-steel-200' : 'text-indigo-900 dark:text-indigo-200'}`}>{kpiDefinition.formula}</code>
            </div>
          )}

          {/* 3. Current Batch Calculation (falls back to a generic example if no batch is selected).
              minimal skips the inputs breakdown - just the calculation sentence and its result. */}
          <div className={`border rounded-lg ${dcu ? 'bg-dcu-slate-50 border-dcu-slate-200 dark:bg-dcu-slate-800 dark:border-dcu-slate-700' : 'bg-slate-50 border-slate-200 dark:bg-gray-800 dark:border-gray-700'} ${minimal ? 'p-2.5' : 'p-3'}`}>
            {!minimal && <h3 className={`text-2xs font-bold uppercase tracking-widest mb-2 ${dcu ? 'text-dcu-slate-500 dark:text-dcu-slate-400' : 'text-slate-500 dark:text-gray-400'}`}>{calcLabel}</h3>}
            {!minimal && (
              <div className="space-y-1 mb-2">
                {calc.inputs.map((input, idx) => (
                  <div key={idx} className="flex justify-between gap-3 text-xs">
                    <span className={dcu ? 'text-dcu-slate-500 dark:text-dcu-slate-400' : 'text-slate-500 dark:text-gray-400'}>{input.label}</span>
                    <span className={`font-semibold text-right ${dcu ? 'text-dcu-slate-800 dark:text-dcu-slate-200' : 'text-slate-800 dark:text-gray-200'}`}>{input.value}</span>
                  </div>
                ))}
              </div>
            )}
            <code className={`font-mono block ${dcu ? 'text-dcu-slate-600 dark:text-dcu-slate-300' : 'text-slate-600 dark:text-gray-300'} ${minimal ? 'text-2xs mb-1.5' : 'text-xs mb-2'}`}>{calc.calculation}</code>
            <div className={`bg-emerald-500 text-white rounded-md text-center font-bold ${minimal ? 'px-2.5 py-1 text-xs' : 'px-3 py-1.5 text-sm'}`}>
              {calc.result}
            </div>
          </div>

          {/* 4. Industry Benchmark */}
          {!minimal && (
            <div className={`border rounded-lg p-3 ${dcu ? 'bg-dcu-steel-50 border-dcu-steel-100 dark:bg-dcu-steel-900/30 dark:border-dcu-steel-800' : 'bg-purple-50 border-purple-100 dark:bg-purple-900/30 dark:border-purple-800'}`}>
              <h3 className={`text-2xs font-bold uppercase tracking-widest mb-1 ${dcu ? 'text-dcu-steel-700 dark:text-dcu-steel-400' : 'text-purple-600 dark:text-purple-400'}`}>Industry Benchmark</h3>
              <p className={`text-sm font-semibold ${dcu ? 'text-dcu-slate-900 dark:text-dcu-slate-100' : 'text-gray-900 dark:text-gray-100'}`}>{kpiDefinition.benchmarkRange}</p>
            </div>
          )}

        </div>

        {/* Footer - skipped in minimal mode, the X button is enough for a one-box popup */}
        {!minimal && (
          <div className={`px-5 py-3 border-t shrink-0 flex justify-end ${dcu ? 'border-dcu-slate-100 bg-dcu-slate-50 dark:border-dcu-slate-800 dark:bg-dcu-slate-800' : 'border-gray-100 bg-gray-50 dark:border-gray-800 dark:bg-gray-800'}`}>
            <button
              onClick={onClose}
              className={`px-4 py-1.5 text-white rounded-lg text-sm font-bold transition-colors ${dcu ? 'bg-dcu-steel-600 hover:bg-dcu-steel-700' : 'bg-indigo-600 hover:bg-indigo-700'}`}
            >
              Close
            </button>
          </div>
        )}

      </div>
    </div>,
    document.body
  );
}
