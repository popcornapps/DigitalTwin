import { useState, useEffect, useMemo } from 'react';
import { Activity, Zap, Clock, ShieldAlert, Info } from 'lucide-react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend, ReferenceArea } from 'recharts';
import { getMockKPIs, getMockParameters, getMockTrendData } from '../../lib/mockData';
import { useFilter } from '../../context/FilterContext';
import { DashboardHeader, KPICard, computeRawBatchCode } from './DashboardShared';
import { useTheme } from '../../context/ThemeContext';
import { getPharmaChartPalette } from '../../lib/chartTheme';

export default function OperatorDashboard() {
  const { selectedPlant, selectedProduct, selectedBatch } = useFilter();
  const { theme } = useTheme();
  const chart = getPharmaChartPalette(theme === 'dark');

  const rawBatchCode = computeRawBatchCode(selectedPlant, selectedProduct, selectedBatch);

  // React states called at top level unconditionally
  const [activeParamName, setActiveParamName] = useState('Temperature');

  // Core Mock data runs safely for all personas
  const mockKPIs = getMockKPIs(selectedPlant, selectedProduct);
  const mockParameters = getMockParameters(rawBatchCode);
  const mockTrendData = getMockTrendData(rawBatchCode);

  // Sync active parameter when parameters change
  useEffect(() => {
    if (mockParameters.length > 0) {
      const exists = mockParameters.some(p => p.name === activeParamName);
      if (!exists) {
        setActiveParamName(mockParameters[0].name);
      }
    }
  }, [rawBatchCode, mockParameters, activeParamName]);

  const activeParamObj = mockParameters.find(p => p.name === activeParamName) || mockParameters[0];

  // Operator Trend Stats Calculation
  const stats = useMemo(() => {
    if (!activeParamObj || mockTrendData.length === 0) return { avg: 0, min: 0, max: 0, variance: 0, stdDev: 0 };

    let sum = 0;
    let min = Infinity;
    let max = -Infinity;

    mockTrendData.forEach(d => {
      const val = d[activeParamName];
      if (typeof val === 'number') {
        sum += val;
        if (val < min) min = val;
        if (val > max) max = val;
      }
    });

    const count = mockTrendData.length;
    const avg = sum / count;

    let sqSum = 0;
    mockTrendData.forEach(d => {
      const val = d[activeParamName];
      if (typeof val === 'number') sqSum += Math.pow(val - avg, 2);
    });

    const variance = sqSum / count;
    const stdDev = Math.sqrt(variance);

    const format = (num: number) => {
      return parseFloat(num.toFixed(activeParamObj.current % 1 === 0 ? 0 : 2));
    };

    return {
      avg: format(avg),
      min: format(min === Infinity ? 0 : min),
      max: format(max === -Infinity ? 0 : max),
      variance: format(variance),
      stdDev: format(stdDev)
    };
  }, [activeParamName, mockTrendData, activeParamObj]);

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <DashboardHeader
        persona="Plant Operator"
        title={`${selectedPlant} Live Monitoring`}
        subtitle={`Active Batch: ${rawBatchCode} | Real-Time Operations Monitoring Console`}
      />

      {/* 1. KPI Cards Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-4">
        <KPICard title="Batch Progress" value={`${mockKPIs.goldenBatchSimilarity + 1}%`} trend="up" trendValue="In Progress" desc="Estimated ~45 mins left" icon={<Clock />} color="text-blue-600 dark:text-blue-400" bg="bg-blue-50 dark:bg-blue-900/30" />
        {mockParameters.slice(0, 4).map(p => (
          <KPICard
            key={p.name}
            title={p.name}
            value={`${p.current} ${p.unit}`}
            trend={p.status === 'normal' ? 'flat' : p.status === 'warning' ? 'up' : 'down'}
            trendValue={p.status === 'normal' ? 'Normal' : p.status === 'warning' ? 'Warning' : 'Critical'}
            desc={`Target Golden: ${p.golden} ${p.unit}`}
            icon={<Activity />}
            color={p.status === 'normal' ? 'text-emerald-600 dark:text-emerald-400' : p.status === 'warning' ? 'text-amber-600 dark:text-amber-400' : 'text-rose-600 dark:text-rose-400'}
            bg={p.status === 'normal' ? 'bg-emerald-50 dark:bg-emerald-900/30' : p.status === 'warning' ? 'bg-amber-50 dark:bg-amber-900/30' : 'bg-rose-50 dark:bg-rose-900/30'}
          />
        ))}
      </div>

      {/* 2. Main content split grid (Chart + Side panels) */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">

        {/* CHARTS CONTAINER (Left 2/3) */}
        <div className="lg:col-span-2 bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm p-6 flex flex-col">
          {/* Header area of Chart */}
          <div className="flex justify-between items-center mb-6">
            <div>
              <h2 className="text-lg font-bold text-gray-900 dark:text-gray-100">Parameter Trend Comparison</h2>
              <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">Real-time telemetry plotted against target golden envelope bands</p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-xs font-bold text-gray-400 dark:text-gray-500 uppercase tracking-widest">Parameter:</span>
              <select
                value={activeParamName}
                onChange={(e) => setActiveParamName(e.target.value)}
                className="bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-xs text-gray-800 dark:text-gray-200 rounded-md py-1 px-2.5 outline-none focus:ring-2 focus:ring-blue-500 font-bold cursor-pointer"
              >
                {mockParameters.map(p => (
                  <option key={p.name} value={p.name}>{p.name}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="h-72 flex-1 min-h-[250px] relative">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={mockTrendData} margin={{ top: 5, right: 10, left: -20, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={chart.grid} />
                <XAxis dataKey="time" stroke={chart.axis} fontSize={11} minTickGap={25} />
                <YAxis
                  domain={['dataMin - ' + (activeParamObj.upperLimit - activeParamObj.lowerLimit)*0.2, 'dataMax + ' + (activeParamObj.upperLimit - activeParamObj.lowerLimit)*0.2]}
                  stroke={chart.axis}
                  fontSize={11}
                  tickFormatter={(val) => typeof val === 'number' ? val.toFixed(1) : val}
                />
                <Tooltip contentStyle={{ borderRadius: '8px', backgroundColor: chart.tooltipBg, border: `1px solid ${chart.tooltipBorder}`, color: chart.tooltipText }} labelStyle={{ color: chart.tooltipText }} />
                <Legend verticalAlign="top" height={36} wrapperStyle={{ fontSize: '11px', color: chart.legendText }} />
                <ReferenceArea y1={activeParamObj.lowerLimit} y2={activeParamObj.upperLimit} fill={chart.reference} fillOpacity={0.06} />
                <Line type="monotone" dataKey={activeParamName} name={`Current ${activeParamName}`} stroke={chart.primary} strokeWidth={2.5} dot={false} />
                <Line type="monotone" dataKey={`golden_${activeParamName}`} name={`Golden target ${activeParamName}`} stroke={chart.reference} strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* SIDE PANELS (Right 1/3) */}
        <div className="flex flex-col gap-6">
          {/* Top Side Panel Card */}
          <div className="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm p-5">
            <h2 className="text-sm font-bold text-gray-800 dark:text-gray-200 uppercase tracking-widest mb-4 flex items-center gap-2">
              <Info className="text-blue-500 h-4.5 w-4.5" /> telemetry stats ({activeParamName})
            </h2>
            <div className="grid grid-cols-2 gap-4 text-xs font-semibold">
              <div className="bg-gray-50 dark:bg-gray-800 border border-gray-100 dark:border-gray-800 p-2.5 rounded-lg flex flex-col justify-center">
                <span className="text-2xs text-gray-400 dark:text-gray-500 uppercase">Average</span>
                <span className="text-sm font-extrabold text-slate-800 dark:text-gray-200 mt-0.5">{stats.avg}</span>
              </div>
              <div className="bg-gray-50 dark:bg-gray-800 border border-gray-100 dark:border-gray-800 p-2.5 rounded-lg flex flex-col justify-center">
                <span className="text-2xs text-gray-400 dark:text-gray-500 uppercase">Std Dev</span>
                <span className="text-sm font-extrabold text-slate-800 dark:text-gray-200 mt-0.5">{stats.stdDev}</span>
              </div>
              <div className="bg-gray-50 dark:bg-gray-800 border border-gray-100 dark:border-gray-800 p-2.5 rounded-lg flex flex-col justify-center">
                <span className="text-2xs text-gray-400 dark:text-gray-500 uppercase">Min / Max</span>
                <span className="text-2xs font-extrabold text-slate-800 dark:text-gray-200 mt-0.5">{stats.min} / {stats.max}</span>
              </div>
              <div className="bg-gray-50 dark:bg-gray-800 border border-gray-100 dark:border-gray-800 p-2.5 rounded-lg flex flex-col justify-center">
                <span className="text-2xs text-gray-400 dark:text-gray-500 uppercase">Variance</span>
                <span className="text-sm font-extrabold text-slate-800 dark:text-gray-200 mt-0.5">{stats.variance}</span>
              </div>
            </div>
          </div>

          {/* Bottom Side Panel Card (Insights) */}
          <div className="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm p-6 flex-1 flex flex-col justify-between">
            <h2 className="text-sm font-bold text-gray-800 dark:text-gray-200 uppercase tracking-widest mb-3.5 flex items-center gap-2">
              <Zap className="text-amber-500 dark:text-amber-400 h-5 w-5" /> AI Process Observation
            </h2>

            <div className={`p-4 rounded-xl border flex-1 flex items-center ${activeParamObj.status === 'normal' ? 'bg-slate-50 dark:bg-gray-800 border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300' : activeParamObj.status === 'warning' ? 'bg-yellow-50/70 dark:bg-yellow-900/30 border-yellow-200 dark:border-yellow-800 text-yellow-800 dark:text-yellow-300' : 'bg-red-50 dark:bg-red-900/30 border-red-200 dark:border-red-800 text-red-800 dark:text-red-300'}`}>
              <div className="space-y-3">
                <p className="text-xs leading-relaxed font-bold">
                  {activeParamObj.status === 'normal'
                    ? `${activeParamName} is operating normally with a stable deviation of ${(activeParamObj.current - activeParamObj.golden).toFixed(2)} ${activeParamObj.unit}. The current trend closely aligns with the Golden Batch profile.`
                    : activeParamObj.status === 'warning'
                    ? `Warning: ${activeParamName} is drifting (+${(activeParamObj.current - activeParamObj.golden).toFixed(2)} ${activeParamObj.unit}). The parameter is nearing the control thresholds.`
                    : `Critical deviation detected in ${activeParamName} (${(activeParamObj.current - activeParamObj.golden).toFixed(2)} ${activeParamObj.unit}). Process has exceeded bounds.`}
                </p>
                <div className="text-2xs font-bold text-gray-400 dark:text-gray-500 flex items-center gap-1.5 pt-3 border-t border-gray-100 dark:border-gray-800">
                  Target Band: <span className="bg-white dark:bg-gray-900 px-2 py-0.5 rounded border border-gray-200 dark:border-gray-700 font-mono text-2xs">{activeParamObj.lowerLimit}-{activeParamObj.upperLimit} {activeParamObj.unit}</span>
                </div>
              </div>
            </div>
          </div>

        </div>
      </div>

      {/* 3. Wide Bottom Panel */}
      <div className="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm p-6">
        <h2 className="text-sm font-bold text-gray-800 dark:text-gray-200 uppercase tracking-widest mb-4 flex items-center gap-2">
          <ShieldAlert className="text-amber-500 dark:text-amber-400 h-5 w-5" /> Parameter Alert Log
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {mockParameters.map(p => {
            const dev = p.current - p.golden;
            return (
              <div key={p.name} className={`p-4 rounded-xl border transition-all hover:shadow-sm ${
                p.status === 'normal'
                  ? 'bg-slate-50 dark:bg-gray-800 border-gray-100 dark:border-gray-800 hover:bg-white hover:dark:bg-gray-900'
                  : p.status === 'warning'
                  ? 'bg-yellow-50 dark:bg-yellow-900/30 border-yellow-200 dark:border-yellow-800 text-yellow-800 dark:text-yellow-300 hover:bg-white hover:dark:bg-gray-900'
                  : 'bg-red-50 dark:bg-red-900/30 border-red-200 dark:border-red-800 text-red-800 dark:text-red-300 hover:bg-white hover:dark:bg-gray-900'
              }`}>
                <div className="flex justify-between items-start mb-2 gap-2 min-w-0">
                  <span className="text-xs font-bold truncate">{p.name}</span>
                  <span className={`w-2 h-2 rounded-full shrink-0 ${
                    p.status === 'normal' ? 'bg-green-500' : p.status === 'warning' ? 'bg-yellow-500' : 'bg-red-500'
                  }`}></span>
                </div>
                <div className="text-lg font-black mt-2">{p.current} {p.unit}</div>
                <div className="text-2xs font-bold text-gray-400 dark:text-gray-500 mt-1 flex justify-between">
                  <span>Target: {p.golden}</span>
                  <span className={dev > 0 ? 'text-red-500 dark:text-red-400' : 'text-blue-500'}>
                    Dev: {dev > 0 ? '+' : ''}{dev.toFixed(2)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

    </div>
  );
}
