// KPI reference content for the DCU (Delayed Coker Unit) side of the app -
// deliberately NOT importing from ./kpiDefinitions (Pharma's own file): this
// interface is structurally identical (not the same type) so it still
// type-checks when passed into the shared, generic KPIInfoModal component,
// with zero cross-import between the two domains' data.

export interface DcuKPIDefinition {
  id: string;
  name: string;
  shortName: string;
  definition: string;
  formula: string;
  exampleCalculation: {
    inputs: { label: string; value: string }[];
    calculation: string;
    result: string;
  };
  benchmarkRange: string;
  category: 'efficiency' | 'quality' | 'performance' | 'energy' | 'similarity';
}

export const DCU_KPI_DEFINITIONS: Record<string, DcuKPIDefinition> = {
  freshFeedThroughput: {
    id: 'freshFeedThroughput',
    name: 'Fresh Feed Throughput',
    shortName: 'Feed Throughput',
    definition: 'How much fresh residue feed the furnace is processing right now - a direct mass-flow reading, not an average over time. Tracks overall unit loading.',
    formula: 'Fresh Feed Throughput = current Furnace Feed Flow Rate',
    exampleCalculation: {
      inputs: [{ label: 'Furnace Feed Flow Rate', value: '180 t/h' }],
      calculation: 'Read directly from the furnace feed flow sensor',
      result: '180 t/h',
    },
    benchmarkRange: 'Illustrative POC value only - a real target throughput depends on unit design capacity (SME confirmation required).',
    category: 'performance',
  },
  cokeYield: {
    id: 'cokeYield',
    name: 'Coke Yield',
    shortName: 'Coke Yield',
    definition: 'The percentage of fresh feed that ends up as solid coke rather than lighter products, computed as a true mass balance over recently completed drum cycles - not the common 1.6xCCR industry rule of thumb, which this POC deliberately avoids asserting as the actual figure.',
    formula: 'Coke Yield % = (Coke Produced tons / Fresh Feed Processed tons) × 100, averaged over recent completed cycles',
    exampleCalculation: {
      inputs: [
        { label: 'Fresh Feed Processed', value: '3,443 tons' },
        { label: 'Coke Produced', value: '736 tons' },
      ],
      calculation: '(736 / 3,443) × 100',
      result: '21.4%',
    },
    benchmarkRange: 'Real refineries commonly see ~20-30 wt% depending on feedstock - illustrative for this POC, not a measured value (SME confirmation required).',
    category: 'efficiency',
  },
  drumCycleTime: {
    id: 'drumCycleTime',
    name: 'Drum Cycle Time',
    shortName: 'Cycle Time',
    definition: 'How long a drum stays in its fill-to-next-fill cycle, averaged over recent completed cycles - includes both the online filling time and offline turnaround.',
    formula: 'Drum Cycle Time = completed_at - started_at, averaged over recent completed cycles',
    exampleCalculation: {
      inputs: [
        { label: 'Started', value: 'Cycle start' },
        { label: 'Completed', value: 'Cycle end' },
      ],
      calculation: 'Average elapsed time across recent completed cycles',
      result: '~25 hours',
    },
    benchmarkRange: 'Illustrative POC duration (compressed for demo purposes) - real cycle times commonly cited at 12-24h+ depending on refinery design (SME confirmation required).',
    category: 'performance',
  },
  drumUtilization: {
    id: 'drumUtilization',
    name: 'Drum Utilization',
    shortName: 'Utilization',
    definition: 'The fraction of a drum\'s total cycle time actually spent filling (online), versus time spent on turnaround steps (steam-out, cooling, decoking, inspection) - averaged over recent completed cycles.',
    formula: 'Drum Utilization % = (minutes in \'filling\' phase / total cycle minutes) × 100, averaged over recent completed cycles',
    exampleCalculation: {
      inputs: [
        { label: 'Filling phase minutes', value: '1,080' },
        { label: 'Total cycle minutes', value: '1,505' },
      ],
      calculation: '(1,080 / 1,505) × 100',
      result: '71.8%',
    },
    benchmarkRange: 'Illustrative for this POC - a real target depends on refinery turnaround efficiency (SME confirmation required).',
    category: 'performance',
  },
  furnaceEfficiency: {
    id: 'furnaceEfficiency',
    name: 'Furnace Efficiency',
    shortName: 'Furnace Eff.',
    definition: 'A simplified heat-balance ratio: how much of the fuel gas\'s energy actually goes into heating the feed, versus being lost. Uses fixed illustrative constants for feed specific heat and fuel heating value, not measured fluid/fuel properties.',
    formula: 'Furnace Efficiency % = (Feed Flow × Specific Heat × (Outlet Temp - Inlet Temp)) / (Fuel Gas Flow × Fuel Heating Value) × 100',
    exampleCalculation: {
      inputs: [
        { label: 'Feed Flow', value: '180 t/h' },
        { label: 'Outlet - Inlet Temp', value: '175°C' },
        { label: 'Fuel Gas Flow', value: '4,200 Nm³/h' },
      ],
      calculation: '(180,000 kg/h × 2.2 kJ/kg·°C × 175°C) / (4,200 Nm³/h × 20,000 kJ/Nm³) × 100',
      result: '~84%',
    },
    benchmarkRange: 'Industry-typical furnace efficiency is commonly cited around 85% - this POC\'s constants are illustrative placeholders, not measured fuel/feed properties (SME confirmation required).',
    category: 'efficiency',
  },
  cokeOffSpecRate: {
    id: 'cokeOffSpecRate',
    name: 'Coke Off-Spec Rate',
    shortName: 'Off-Spec Rate',
    definition: 'The percentage of recently completed drum cycles whose simulated coke-quality lab result (sulphur/VCM) fell outside the illustrative spec band used in this POC.',
    formula: 'Coke Off-Spec Rate % = (off-spec completed cycles / total completed cycles) × 100, over recent completed cycles',
    exampleCalculation: {
      inputs: [
        { label: 'Off-spec cycles', value: '1' },
        { label: 'Total completed cycles', value: '20' },
      ],
      calculation: '(1 / 20) × 100',
      result: '5%',
    },
    benchmarkRange: 'Illustrative POC spec band, not a real product specification - actual coke grade specs vary by customer (SME confirmation required).',
    category: 'quality',
  },
  activeFaults: {
    id: 'activeFaults',
    name: 'Active Faults',
    shortName: 'Active Faults',
    definition: 'The number of currently open (unresolved) DCU alerts across the unit - both deterministic parameter-deviation alerts and ML fault classifier alerts. An alert closes itself once the underlying reading returns to its expected band.',
    formula: "Active Faults = count of alerts with status = 'Open'",
    exampleCalculation: {
      inputs: [{ label: 'Open alerts', value: '2' }],
      calculation: "Count of alerts currently in the 'Open' state",
      result: '2',
    },
    benchmarkRange: 'Lower is better - any non-zero count warrants a look at the DCU Alert Inbox (SME confirmation required for acceptable thresholds).',
    category: 'quality',
  },
};

export function getDcuKPIDefinition(kpiId: string): DcuKPIDefinition | undefined {
  return DCU_KPI_DEFINITIONS[kpiId];
}
