import { useState, useEffect, useMemo } from 'react';
import { Zap, ShieldAlert, Award, FileText, CheckCircle2, AlertCircle } from 'lucide-react';
import { XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, BarChart, Bar } from 'recharts';
import { getMockAnomalies } from '../../lib/mockData';
import { useFilter } from '../../context/FilterContext';
import { DashboardHeader, KPICard, computeRawBatchCode } from './DashboardShared';
import { resolveQualityReport, QUALITY_INFLUENCE_DATA } from './placeholderData';
import { useTheme } from '../../context/ThemeContext';
import { getPharmaChartPalette } from '../../lib/chartTheme';

export default function QualityDashboard() {
  const { selectedPlant, selectedProduct, selectedBatch } = useFilter();
  const { theme } = useTheme();
  const chart = getPharmaChartPalette(theme === 'dark');

  const rawBatchCode = computeRawBatchCode(selectedPlant, selectedProduct, selectedBatch);

  // React states called at top level unconditionally
  const [activeAnomalyId, setActiveAnomalyId] = useState<string | null>(null);

  // Core Mock data runs safely for all personas
  const rawAnomalies = getMockAnomalies(rawBatchCode);

  // Quality Report resolution (placeholder/mock data - see placeholderData.ts)
  const qualityReport = useMemo(() => resolveQualityReport(rawBatchCode), [rawBatchCode]);

  // Quality Anomaly Log resolution
  const enrichedAnomalies = useMemo(() => {
    return rawAnomalies.map((anm, idx) => {
      const isFirst = idx === 0 || anm.parameter.toLowerCase().includes('flow');
      if (isFirst) {
        return {
          ...anm,
          stage: 'Drying & Solvent Recovery',
          riskLevel: 'High',
          rootCause: 'Primary dry-bleed exhaust damper actuator sticking due to thermal expansion variance (+4.5°C over control threshold).',
          qualityImpact: 'Potential moisture level deviation in the final granule blend. Dissolution profile may drift if final drying runtime is not extended.',
          recommendations: [
            'Reduce drying airflow by 3% to normalize static pressure',
            'Verify pressure sensor calibration on Dryer-03',
            'Inspect inlet air temperature controls for sensor drift'
          ]
        };
      }
      return {
        ...anm,
        stage: 'Granulation Mixing',
        riskLevel: 'Medium',
        rootCause: 'Slight powder feed rate fluctuations from the micro-feeder screw conveyor due to bulk density variance.',
        qualityImpact: 'Slight granule size distribution variation. Higher particle agglomeration rate in tablet press stage.',
        recommendations: [
          'Execute zero-point calibration on feed hopper weigh scales',
          'Inspect screw feeder conveyor for product buildup',
          'Maintain agitator drive shaft speed locked at 22 RPM'
        ]
      };
    });
  }, [rawAnomalies]);

  // Sync anomaly selection
  useEffect(() => {
    if (enrichedAnomalies.length > 0) {
      const exists = enrichedAnomalies.some(a => a.id === activeAnomalyId);
      if (!exists) {
        setActiveAnomalyId(enrichedAnomalies[0].id);
      }
    } else {
      setActiveAnomalyId(null);
    }
  }, [enrichedAnomalies, activeAnomalyId]);

  const activeAnomaly = enrichedAnomalies.find(a => a.id === activeAnomalyId) || enrichedAnomalies[0] || null;

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <DashboardHeader
        persona="Quality Engineer"
        title={`${selectedPlant} Quality Analytics`}
        subtitle={`Batch: ${rawBatchCode} | Critical Quality Attributes & Release Assessment`}
      />

      {/* 1. KPI Cards Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-4">
        <KPICard title="Overall Quality Score" value={qualityReport.score} trend="up" trendValue="+0.4%" desc="Target threshold: >95%" icon={<Award />} color="text-indigo-600 dark:text-indigo-400" bg="bg-indigo-50 dark:bg-indigo-900/30" />
        <KPICard
          title="Release Status"
          value={qualityReport.status}
          trend="flat"
          trendValue={qualityReport.risk + ' Risk'}
          desc="CQA Compliance evaluation"
          icon={<FileText />}
          color={qualityReport.status === 'Approved' ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}
          bg={qualityReport.status === 'Approved' ? 'bg-emerald-50/50 dark:bg-emerald-900/30' : 'bg-amber-50/50 dark:bg-amber-900/30'}
        />
        <KPICard title="CQAs Passed" value={qualityReport.passedCount} trend="flat" trendValue="Verified" desc="Passed Critical attributes" icon={<CheckCircle2 />} color="text-teal-600 dark:text-teal-400" bg="bg-teal-50 dark:bg-teal-900/30" />
        <KPICard title="Active Incident Record" value={rawAnomalies.length.toString()} trend="flat" trendValue="Log Checked" desc="Total anomalies in run" icon={<ShieldAlert />} color="text-amber-600 dark:text-amber-400" bg="bg-amber-50 dark:bg-amber-900/30" />
        <KPICard title="Risk Profile" value={`${qualityReport.risk} Risk`} trend="down" trendValue="-1 mitig" desc="Assessed quality exception risk" icon={<AlertCircle />} color={qualityReport.risk === 'Low' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'} bg={qualityReport.riskColor} />
      </div>

      {/* 2. Main content split grid (Chart + Side panels) */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">

        {/* CHARTS CONTAINER (Left 2/3) */}
        <div className="lg:col-span-2 bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm p-6 flex flex-col">
          {/* Header area of Chart */}
          <div className="flex justify-between items-start mb-6">
            <div>
              <h2 className="text-lg font-bold text-gray-900 dark:text-gray-100 mb-0.5">Critical Quality Drivers</h2>
              <p className="text-xs text-gray-400 dark:text-gray-500">Statistical correlation impact weights on final batch release approval specs</p>
            </div>
          </div>

          <div className="h-72 flex-1 min-h-[250px]">
            <ResponsiveContainer width="100%" height="100%">
              {/* Hardcoded influence weights (placeholder/mock - see placeholderData.ts) */}
              <BarChart data={QUALITY_INFLUENCE_DATA} layout="vertical" margin={{ top: 5, right: 30, left: 10, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" horizontal={true} vertical={false} stroke={chart.grid} />
                <XAxis type="number" domain={[0, 100]} hide />
                <YAxis dataKey="parameter" type="category" width={110} axisLine={false} tickLine={false} tick={{ fill: chart.axis, fontSize: 11, fontWeight: 600 }} />
                <Tooltip
                  cursor={{ fill: chart.grid, opacity: 0.4 }}
                  contentStyle={{ backgroundColor: chart.tooltipBg, border: `1px solid ${chart.tooltipBorder}`, color: chart.tooltipText }}
                  labelStyle={{ color: chart.tooltipText }}
                />
                <Bar dataKey="influence" name="Influence Weight (%)" fill={chart.primary} radius={[0, 4, 4, 0]} barSize={22} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* SIDE PANELS (Right 1/3) */}
        <div className="flex flex-col gap-6">
          {/* Top Side Panel Card */}
          <div className="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm p-6 space-y-3.5">
            <h2 className="text-sm font-bold text-gray-800 dark:text-gray-200 uppercase tracking-widest flex items-center gap-2">
              <ShieldAlert className="text-teal-600 dark:text-teal-400 h-5 w-5" /> Release Recommendation
            </h2>
            <div className={`p-4 rounded-xl border text-center ${
              qualityReport.releaseStatus === 'Approved for Release'
                ? 'bg-emerald-50 dark:bg-emerald-900/30 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                : 'bg-amber-50/50 dark:bg-amber-900/30 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800'
            }`}>
              {qualityReport.releaseStatus === 'Approved for Release' ? (
                <div className="flex flex-col items-center gap-1">
                  <CheckCircle2 size={24} className="text-emerald-600 dark:text-emerald-400" />
                  <span className="text-xs font-black uppercase tracking-wider mt-1">Ready for Release</span>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-1">
                  <AlertCircle size={24} className="text-amber-600 dark:text-amber-400" />
                  <span className="text-xs font-black uppercase tracking-wider mt-1">Requires Review / Action</span>
                </div>
              )}
            </div>
            <p className="text-2xs text-gray-500 dark:text-gray-400 font-semibold leading-relaxed text-center">
              {qualityReport.releaseExplanation}
            </p>
          </div>

          {/* Bottom Side Panel Card (Insights) */}
          <div className="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm p-6 flex-1 flex flex-col justify-between">
            <h2 className="text-sm font-bold text-gray-800 dark:text-gray-200 uppercase tracking-widest mb-3.5 flex items-center gap-2">
              <Zap className="text-amber-500 dark:text-amber-400 h-5 w-5" /> AI Quality Assessment
            </h2>

            <div className="bg-slate-50 dark:bg-gray-800 border border-gray-100 dark:border-gray-800 rounded-xl p-4 flex-1 flex flex-col justify-center">
              <p className="text-xs text-gray-600 dark:text-gray-400 italic font-semibold leading-relaxed">
                "{qualityReport.aiSummary}"
              </p>
            </div>
          </div>

        </div>
      </div>

      {/* 3. Wide Bottom Panel */}
      <div className="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm p-6 space-y-4">
        <div className="flex items-center justify-between pl-1">
          <h2 className="text-sm font-bold text-gray-800 dark:text-gray-200 uppercase tracking-widest flex items-center gap-2">
            <ShieldAlert className="text-amber-500 dark:text-amber-400 h-5 w-5" /> Incident Investigation Log
          </h2>
          <span className="text-xs font-bold text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-gray-800 px-2.5 py-0.5 rounded-full">{enrichedAnomalies.length} Records</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-5">
          {/* List left (1/3) */}
          <div className="md:col-span-1 space-y-3 max-h-[300px] overflow-y-auto pr-1">
            {enrichedAnomalies.map((anm) => {
              const isActive = activeAnomaly?.id === anm.id;
              const isCritical = anm.severity === 'High' || anm.riskLevel === 'High';
              return (
                <div
                  key={anm.id}
                  onClick={() => setActiveAnomalyId(anm.id)}
                  className={`bg-white dark:bg-gray-900 rounded-xl border p-4 cursor-pointer transition-all hover:bg-slate-50 hover:dark:bg-gray-800 ${
                    isActive
                      ? 'border-indigo-500 ring-2 ring-indigo-50 dark:ring-indigo-900/40 font-bold'
                      : 'border-gray-200 dark:border-gray-700'
                  }`}
                >
                  <div className="flex justify-between items-center gap-2 text-2xs font-bold text-gray-400 dark:text-gray-500 mb-1 min-w-0">
                    <span className="truncate">{anm.id}</span>
                    <span className="shrink-0">{anm.time}</span>
                  </div>
                  <span className="text-xs font-black text-gray-700 dark:text-gray-300 block mb-1.5">{anm.parameter} Exception</span>
                  <span className={`inline-flex px-1.5 py-0.5 rounded text-2xs font-black uppercase ${
                    isCritical ? 'bg-red-100 dark:bg-red-900/40 text-red-800 dark:text-red-300' : 'bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300'
                  }`}>
                    {isCritical ? 'Critical' : 'Warning'}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Detail right (2/3) */}
          <div className="md:col-span-2 bg-slate-50 dark:bg-gray-800 border border-gray-100 dark:border-gray-800 rounded-xl p-5">
            {activeAnomaly ? (
              <div className="space-y-4">
                <div className="flex justify-between items-start border-b border-gray-200 dark:border-gray-700 pb-2">
                  <div>
                    <h3 className="text-sm font-black text-gray-800 dark:text-gray-200">{activeAnomaly.id} - {activeAnomaly.parameter} Deviation</h3>
                    <p className="text-2xs text-gray-400 dark:text-gray-500 font-bold mt-1">Stage: {activeAnomaly.stage} | Risk: {activeAnomaly.riskLevel}</p>
                  </div>
                </div>
                <div>
                  <span className="text-2xs font-bold text-gray-400 dark:text-gray-500 uppercase tracking-widest block mb-1">Root Cause Analysis</span>
                  <p className="text-xs text-gray-700 dark:text-gray-300 leading-relaxed font-semibold bg-white dark:bg-gray-900 p-3 border border-gray-200 dark:border-gray-700 rounded-lg">{activeAnomaly.rootCause}</p>
                </div>
                <div>
                  <span className="text-2xs font-bold text-gray-400 dark:text-gray-500 uppercase tracking-widest block mb-1">Assessed Product Quality Impact</span>
                  <p className="text-xs text-gray-600 dark:text-gray-400 leading-relaxed font-semibold">{activeAnomaly.qualityImpact}</p>
                </div>
                <div>
                  <span className="text-2xs font-bold text-gray-400 dark:text-gray-500 uppercase tracking-widest block mb-1">Corrective recommendation directives</span>
                  <ul className="list-disc pl-4 space-y-1 mt-1 text-xs text-indigo-700 dark:text-indigo-400 font-bold">
                    {activeAnomaly.recommendations.map((rec, i) => <li key={i}>{rec}</li>)}
                  </ul>
                </div>
              </div>
            ) : (
              <div className="text-center text-gray-400 dark:text-gray-500 py-10 font-bold text-xs select-none">No anomaly selected for root-cause check</div>
            )}
          </div>
        </div>
      </div>

    </div>
  );
}
