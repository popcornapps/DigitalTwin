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
export function DashboardHeader({ persona, title, subtitle }: { persona: string; title: string; subtitle: string }) {
  return (
    <div className="flex flex-col md:flex-row md:justify-between md:items-end gap-2 border-b border-gray-200 pb-3">
      <div>
        <div className="flex items-center gap-2">
          <span className="px-2 py-0.5 rounded text-2xs font-extrabold uppercase bg-blue-50 text-blue-600 border border-blue-200">
            {persona} View
          </span>
        </div>
        <h1 className="text-2xl font-bold text-gray-900 mt-1.5">{title}</h1>
        <p className="text-sm text-gray-500 mt-0.5">{subtitle}</p>
      </div>
    </div>
  );
}

export function KPICard({
  title, value, trend: _trend, trendValue, desc, icon, color, bg, note, floatingTooltip
}: {
  title: string, value: string, trend?: 'up' | 'down' | 'flat', trendValue: string, desc: string, icon: React.ReactNode, color: string, bg: string, note?: string,
  // Trial: click/touch-triggered tooltip that floats above the card
  // (absolute position, no layout shift) instead of the default expand-in-
  // place behavior below. Only one card opts into this for now (see its call
  // site) while it's being tried out - every other card is untouched.
  floatingTooltip?: boolean
}) {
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
    <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4 flex flex-col justify-between hover:shadow-md transition-all duration-200">
      <div className="flex justify-between items-start mb-2">
        <p className="text-xs text-gray-500 font-bold uppercase tracking-wider">{title}</p>
        {hasNote ? (
          floatingTooltip ? (
            <div ref={infoRef} className="relative">
              <button
                type="button"
                onClick={() => setShowNote((s) => !s)}
                className="text-indigo-400 hover:text-indigo-600 transition-colors"
              >
                <Info size={14} />
              </button>
              {showNote && (
                <div className="absolute bottom-full right-0 mb-2 w-56 z-20 rounded-lg bg-white text-gray-700 text-2xs font-bold leading-snug p-3 shadow-lg border border-gray-200">
                  {note}
                  <div className="absolute top-full right-3 -mt-1 w-2 h-2 bg-white border-b border-r border-gray-200 rotate-45" />
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowNote((s) => !s)}
              className="text-indigo-400 hover:text-indigo-600 transition-colors"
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
          <p className="text-lg font-black text-gray-900 leading-none">{value}</p>
          <div className="flex items-center text-2xs font-bold mb-0.5">
            <span className={
              trendValue.includes('+') || trendValue === 'Warning' || trendValue === 'Critical'
                ? 'text-rose-600'
                : trendValue === 'Normal' || trendValue === 'Approved' || trendValue.includes('Track') || trendValue.includes('Asses') || trendValue.includes('Check')
                ? 'text-emerald-600'
                : 'text-gray-500'
            }>{trendValue}</span>
          </div>
        </div>
        <p className="text-2xs font-semibold text-gray-400 leading-tight mt-1">{desc}</p>
        {hasNote && showNote && !floatingTooltip && (
          <p className="text-2xs font-semibold text-indigo-500 leading-snug mt-2 pt-2 border-t border-gray-100">{note}</p>
        )}
      </div>
    </div>
  );
}
