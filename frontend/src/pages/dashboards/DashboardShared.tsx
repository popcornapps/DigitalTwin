import React, { useState, useEffect, useRef } from 'react';
import { Info } from 'lucide-react';

// Shared pieces used by every persona dashboard (Manager / Operator /
// Quality). Extracted from the original single Dashboard component so the
// three persona views can import them instead of duplicating the markup.

// Resolves the batch code shown in the header/mock lookups: when no specific
// batch is selected ("All Batches"), synthesizes a stable code from the
// plant/product prefixes; otherwise uses the explicitly selected batch.
export function computeRawBatchCode(selectedPlant: string, selectedProduct: string, selectedBatch: string): string {
  return selectedBatch === 'All Batches'
    ? `${selectedPlant.substring(0, 3).toUpperCase()}-${selectedProduct.substring(0, 3).toUpperCase()}-018`
    : selectedBatch;
}

// Header block shared by all three persona dashboards - only the title and
// subtitle differ per persona (the badge always reads "<persona> View").
// `theme="dcu"` is an opt-in Accellor restyle (see KPIInfoModal for the same
// pattern) - omitted entirely, Pharma's three dashboards render exactly as
// before.
export function DashboardHeader({ persona, title, subtitle, theme }: { persona: string; title: string; subtitle: string; theme?: 'dcu' }) {
  const dcu = theme === 'dcu';
  return (
    <div className={`flex flex-col md:flex-row md:justify-between md:items-end gap-2 border-b pb-3 ${dcu ? 'border-dcu-slate-200 dark:border-dcu-slate-800' : 'border-gray-200 dark:border-gray-800'}`}>
      <div>
        <div className="flex items-center gap-2">
          <span className={`px-2 py-0.5 rounded text-2xs font-extrabold uppercase border ${dcu ? 'bg-dcu-steel-50 text-dcu-steel-700 border-dcu-steel-200 dark:bg-dcu-steel-900/30 dark:text-dcu-steel-400 dark:border-dcu-steel-800' : 'bg-blue-50 text-blue-600 border-blue-200 dark:bg-blue-900/30 dark:text-blue-400 dark:border-blue-800'}`}>
            {persona} View
          </span>
        </div>
        <h1 className={`text-2xl font-bold mt-1.5 ${dcu ? 'font-dcuDisplay text-dcu-slate-900 dark:text-dcu-slate-50' : 'text-gray-900 dark:text-gray-100'}`}>{title}</h1>
        <p className={`text-sm mt-0.5 ${dcu ? 'text-dcu-slate-500 dark:text-dcu-slate-400' : 'text-gray-500 dark:text-gray-400'}`}>{subtitle}</p>
      </div>
    </div>
  );
}

export function KPICard({
  title, value, trend: _trend, trendValue, desc, icon, color, bg, note, floatingTooltip, theme
}: {
  title: string, value: string, trend?: 'up' | 'down' | 'flat', trendValue: string, desc: string, icon: React.ReactNode, color: string, bg: string, note?: string,
  // Trial: click/touch-triggered tooltip that floats above the card
  // (absolute position, no layout shift) instead of the default expand-in-
  // place behavior below. Only one card opts into this for now (see its call
  // site) while it's being tried out - every other card is untouched.
  floatingTooltip?: boolean
  theme?: 'dcu'
}) {
  const dcu = theme === 'dcu';
  const hasNote = !!note;
  // Revealed in normal document flow (not an absolutely-positioned overlay/modal)
  // so it pushes the card taller instead of covering the value/description above it.
  const [showNote, setShowNote] = useState(false);
  const infoRef = useRef<HTMLDivElement>(null);

  // Floating variant only: close on a click/tap anywhere outside the icon/
  // tooltip - the default variant doesn't need this since its note is
  // in-flow and toggled by the same button that opened it.
  useEffect(() => {
    if (!floatingTooltip || !showNote) return;
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (infoRef.current && !infoRef.current.contains(e.target as Node)) {
        setShowNote(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  }, [floatingTooltip, showNote]);

  return (
    <div className={`bg-white border shadow-sm p-4 flex flex-col justify-between hover:shadow-md transition-all duration-200 ${dcu ? 'rounded-dcu-card border-dcu-slate-200 dark:bg-dcu-slate-900 dark:border-dcu-slate-700' : 'rounded-xl border-gray-200 dark:bg-gray-900 dark:border-gray-700'}`}>
      <div className="flex justify-between items-start mb-2">
        <p className={`text-xs font-bold uppercase tracking-wider ${dcu ? 'text-dcu-slate-500 dark:text-dcu-slate-400' : 'text-gray-500 dark:text-gray-400'}`}>{title}</p>
        {hasNote ? (
          floatingTooltip ? (
            <div ref={infoRef} className="relative">
              <button
                type="button"
                onClick={() => setShowNote((s) => !s)}
                className={`transition-colors ${dcu ? 'text-dcu-steel-400 hover:text-dcu-steel-600 dark:text-dcu-steel-500 dark:hover:text-dcu-steel-300' : 'text-indigo-400 hover:text-indigo-600 dark:text-indigo-500 dark:hover:text-indigo-300'}`}
              >
                <Info size={14} />
              </button>
              {showNote && (
                <div className={`absolute bottom-full right-0 mb-2 w-56 z-20 rounded-lg text-2xs font-bold leading-snug p-3 shadow-lg border ${dcu ? 'bg-white text-dcu-slate-700 border-dcu-slate-200 dark:bg-dcu-slate-800 dark:text-dcu-slate-300 dark:border-dcu-slate-700' : 'bg-white text-gray-700 border-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:border-gray-700'}`}>
                  {note}
                  <div className={`absolute top-full right-3 -mt-1 w-2 h-2 bg-white border-b border-r rotate-45 ${dcu ? 'border-dcu-slate-200 dark:bg-dcu-slate-800 dark:border-dcu-slate-700' : 'border-gray-200 dark:bg-gray-800 dark:border-gray-700'}`} />
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowNote((s) => !s)}
              className={`transition-colors ${dcu ? 'text-dcu-steel-400 hover:text-dcu-steel-600 dark:text-dcu-steel-500 dark:hover:text-dcu-steel-300' : 'text-indigo-400 hover:text-indigo-600 dark:text-indigo-500 dark:hover:text-indigo-300'}`}
            >
              <Info size={14} />
            </button>
          )
        ) : (
          <div className={`p-1.5 rounded-lg ${bg} ${color}`}>
            {React.cloneElement(icon as React.ReactElement, { size: 16 })}
          </div>
        )}
      </div>
      <div>
        <div className="flex items-end gap-2 mb-1">
          <p className={`text-lg font-black leading-none ${dcu ? 'text-dcu-slate-900 dark:text-dcu-slate-50' : 'text-gray-900 dark:text-gray-100'}`}>{value}</p>
          <div className="flex items-center text-2xs font-bold mb-0.5">
            <span className={
              trendValue.includes('+') || trendValue === 'Warning' || trendValue === 'Critical'
                ? (dcu ? 'text-dcu-red-600 dark:text-dcu-red-400' : 'text-rose-600 dark:text-rose-400')
                : trendValue === 'Normal' || trendValue === 'Approved' || trendValue.includes('Track') || trendValue.includes('Asses') || trendValue.includes('Check')
                ? 'text-emerald-600 dark:text-emerald-400'
                : (dcu ? 'text-dcu-slate-500 dark:text-dcu-slate-400' : 'text-gray-500 dark:text-gray-400')
            }>{trendValue}</span>
          </div>
        </div>
        <p className={`text-2xs font-semibold leading-tight mt-1 ${dcu ? 'text-dcu-slate-400 dark:text-dcu-slate-500' : 'text-gray-400 dark:text-gray-500'}`}>{desc}</p>
        {hasNote && showNote && !floatingTooltip && (
          <p className={`text-2xs font-semibold leading-snug mt-2 pt-2 border-t ${dcu ? 'text-dcu-steel-500 border-dcu-slate-100 dark:text-dcu-steel-400 dark:border-dcu-slate-800' : 'text-indigo-500 border-gray-100 dark:text-indigo-400 dark:border-gray-800'}`}>{note}</p>
        )}
      </div>
    </div>
  );
}
