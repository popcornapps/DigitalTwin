import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';

export interface DcuSelectOption {
  value: string;
  label: string;
}

export interface DcuSelectGroup {
  label: string;
  options: DcuSelectOption[];
}

interface DcuSelectProps {
  value: string;
  onChange: (value: string) => void;
  options?: DcuSelectOption[];
  groups?: DcuSelectGroup[];
  placeholder?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  className?: string;
  buttonClassName?: string;
}

// Oil & Gas/DCU only. A native <select>'s closed box can be restyled with
// CSS, but its OPENED options list is rendered by the OS/browser and can
// never pick up brand colors - this replaces it with a real (div-based)
// listbox so the open state matches the Accellor reference too, not just
// the closed box. Mirrors the already-existing persona dropdown pattern in
// App.tsx's Header (button + fixed-overlay + absolute panel).
export function DcuSelect({ value, onChange, options, groups, placeholder, disabled, size = 'md', className = '', buttonClassName = '' }: DcuSelectProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [panelPos, setPanelPos] = useState<{ top: number; right: number; minWidth: number } | null>(null);

  // Rendered through a portal (below) so an ancestor modal's `overflow-hidden`
  // (needed for its own rounded corners) can't clip the open panel - ANY
  // in-flow absolute positioning here would still get clipped by that
  // ancestor regardless of z-index. Anchored to the button's right edge
  // (not left) so it opens growing left/up, which keeps it on-screen even
  // when the button itself sits at the right edge of a modal.
  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    setPanelPos({ top: rect.bottom + 6, right: Math.max(8, window.innerWidth - rect.right), minWidth: rect.width });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const flatOptions = groups ? groups.flatMap((g) => g.options) : (options ?? []);
  const selected = flatOptions.find((o) => o.value === value);

  const sizeCls = size === 'sm' ? 'text-xs py-1.5' : 'text-sm py-2';

  const renderOption = (opt: DcuSelectOption) => (
    <button
      key={opt.value}
      type="button"
      role="option"
      aria-selected={opt.value === value}
      onClick={() => { onChange(opt.value); setOpen(false); }}
      className={`w-full text-left px-3 py-2 text-sm flex items-center justify-between gap-2 transition-colors ${
        opt.value === value
          ? 'bg-dcu-steel-50 text-dcu-steel-700 font-semibold dark:bg-dcu-steel-900/30 dark:text-dcu-steel-400'
          : 'text-dcu-slate-700 hover:bg-dcu-slate-50 dark:text-dcu-slate-300 dark:hover:bg-dcu-slate-800'
      }`}
    >
      <span className="truncate min-w-0 flex-1">{opt.label}</span>
      {opt.value === value && (
        <svg className="h-3.5 w-3.5 text-dcu-steel-600 dark:text-dcu-steel-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
        </svg>
      )}
    </button>
  );

  return (
    <div ref={rootRef} className={`relative inline-block ${className}`}>
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`w-full flex items-center justify-between gap-2 px-3 bg-dcu-slate-50 border border-dcu-slate-200 text-dcu-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-dcu-steel-500 disabled:opacity-50 disabled:cursor-not-allowed dark:bg-dcu-slate-800 dark:border-dcu-slate-700 dark:text-dcu-slate-200 ${sizeCls} ${buttonClassName}`}
      >
        <span className="truncate min-w-0 flex-1 text-left">{selected?.label ?? placeholder ?? ''}</span>
        <ChevronDown size={14} className={`text-dcu-steel-600 dark:text-dcu-steel-400 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && panelPos && createPortal(
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div
            role="listbox"
            style={{ top: panelPos.top, right: panelPos.right, minWidth: panelPos.minWidth }}
            className="fixed w-max max-w-sm max-h-72 overflow-y-auto overflow-x-hidden bg-white border border-dcu-slate-200 rounded-lg shadow-xl z-50 py-1.5 animate-fade-in-dropdown dark:bg-dcu-slate-900 dark:border-dcu-slate-700"
          >
            {groups
              ? groups.map((g) => (
                  <div key={g.label}>
                    <div className="px-3 pt-1.5 pb-1 text-2xs font-bold text-dcu-slate-400 uppercase tracking-wider dark:text-dcu-slate-500">{g.label}</div>
                    {g.options.map(renderOption)}
                  </div>
                ))
              : flatOptions.map(renderOption)}
          </div>
        </>,
        document.body,
      )}
    </div>
  );
}
