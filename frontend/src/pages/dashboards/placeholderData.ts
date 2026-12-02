// PLACEHOLDER / MOCK data for the Quality Engineer dashboard.
//
// None of this is backed by the real API yet - it's hardcoded sample content
// used to populate the Quality view until the corresponding backend data
// exists. Keep these clearly separated so they're easy to find and replace
// when real data is wired up.

// Quality Report resolution - hardcoded sample report keyed off the last 3
// digits of the batch code (placeholder for a real CQA/release-assessment API).
export function resolveQualityReport(rawBatchCode: string) {
  const suffix = rawBatchCode.substring(rawBatchCode.length - 3);
  if (suffix === '018') {
    return {
      score: '97.4%',
      status: 'Requires Review',
      passedCount: '4 / 5',
      risk: 'Medium',
      riskColor: 'text-amber-600 bg-amber-50 border-amber-100',
      statusColor: 'text-amber-800 bg-amber-100 border-amber-200',
      aiSummary: 'The selected batch has completed primary granulation. However, the final moisture level (2.3%) is hovering above the target ceiling of 2.0%. A drying stage verification is recommended before release.',
      releaseStatus: 'Requires Review',
      releaseExplanation: 'Moisture levels exceed normal ceiling limit by 0.3%. Granulation temperature deviation investigation advised.'
    };
  }
  if (suffix === '017') {
    return {
      score: '99.4%',
      status: 'Approved',
      passedCount: '5 / 5',
      risk: 'Low',
      riskColor: 'text-emerald-700 bg-emerald-50 border-emerald-100',
      statusColor: 'text-emerald-800 bg-emerald-100 border-emerald-200',
      aiSummary: 'The selected batch conforms strictly to Critical Quality Attributes. Purities, hardness metrics, and dissolution profiles exceed standards. Approved for immediate release.',
      releaseStatus: 'Approved for Release',
      releaseExplanation: 'Batch complies fully with compendial specification bounds. Release recommended.'
    };
  }
  if (suffix === '016') {
    return {
      score: '91.2%',
      status: 'Requires Review',
      passedCount: '1 / 5',
      risk: 'High',
      riskColor: 'text-rose-700 bg-rose-50 border-rose-100',
      statusColor: 'text-rose-800 bg-rose-100 border-rose-200',
      aiSummary: 'Critical failures detected in Dissolution, Purity, Content Uniformity and Hardness attributes. Rejecting release recommendation. In-depth investigation requested.',
      releaseStatus: 'Requires Review',
      releaseExplanation: 'Critical spec violations in hardness and purity prevent automated release flow.'
    };
  }
  return {
    score: '99.8%',
    status: 'Approved',
    passedCount: '5 / 5',
    risk: 'Low',
    riskColor: 'text-emerald-700 bg-emerald-50 border-emerald-100',
    statusColor: 'text-emerald-800 bg-emerald-100 border-emerald-200',
    aiSummary: 'Excellent analytical uniformity and purity matching Golden Reference Batch conditions. Released with high confidence.',
    releaseStatus: 'Approved for Release',
    releaseExplanation: 'Strict compliance with golden parameters verified. Ready for inventory release.'
  };
}

// Hardcoded influence weights for the "Critical Quality Drivers" bar chart -
// placeholder until a real correlation/feature-importance API exists.
export const QUALITY_INFLUENCE_DATA = [
  { parameter: 'Drying Time', influence: 85 },
  { parameter: 'Temperature', influence: 72 },
  { parameter: 'Mixing Speed', influence: 62 },
  { parameter: 'Pressure', influence: 41 },
  { parameter: 'Humidity', influence: 18 }
];
