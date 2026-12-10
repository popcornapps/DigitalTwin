from dataclasses import dataclass, field
from datetime import datetime


@dataclass
class DcuDrumCycle:
    cycle_id: str
    drum_id: str  # 'DRUM-A' | 'DRUM-B'
    cycle_number: int
    phase: str  # 'warm_up' | 'filling' | 'steam_out' | 'cooling' | 'decoking' | 'inspection' | 'complete'
    status: str  # 'Running' | 'Completed'
    started_at: datetime
    elapsed_minutes: int
    target_duration_minutes: int
    # Ground truth for which fault (if any) this cycle was built with -
    # 'Normal' if none. Picked at construction for the 3 drum-owned faults
    # (Foam-over Risk/Abnormal Drum Cycle/Uneven Cooling); amended to
    # 'Off-spec Coke' at completion if the simulated lab result comes back
    # off-spec (see registry.py). The live ML classifier never reads this -
    # it's for labeling/spot-checking only.
    fault_label: str = 'Normal'
    fresh_feed_processed_tons: float | None = None
    coke_produced_tons: float | None = None
    completed_at: datetime | None = None


@dataclass
class DcuTelemetryReading:
    entity_id: str  # 'FURNACE-01' | 'FRACTIONATOR-01' | 'DRUM-A' | 'DRUM-B'
    cycle_id: str | None  # set for drum rows only
    elapsed_minutes: int
    recorded_at: datetime
    furnace_inlet_temp: float | None = None
    furnace_outlet_temp: float | None = None
    furnace_tube_skin_temp: float | None = None
    furnace_feed_flow_rate: float | None = None
    fuel_gas_flow_rate: float | None = None
    feed_ccr: float | None = None
    feed_sulphur_content: float | None = None
    fractionator_bottoms_temp: float | None = None
    drum_pressure: float | None = None
    drum_vapor_outlet_temp: float | None = None
    drum_skin_temp: float | None = None
    drum_fill_level: float | None = None


@dataclass
class DcuLabResult:
    cycle_id: str
    drum_id: str
    measured_at: datetime
    sulphur_pct: float
    metals_ppm: float
    vcm_pct: float
    moisture_pct: float
    off_spec: bool


@dataclass
class DcuAlert:
    alert_id: str
    entity_id: str
    parameter: str  # one of the 12 parameter keys, a KPI key, or one of the 6 fault-class names (disambiguated by `source`)
    source: str  # 'dcu_parameter' | 'dcu_ml_classifier' | 'dcu_kpi_prediction'
    trigger_type: str  # 'current' | 'predicted' | 'both'
    severity: str  # 'Warning' | 'Critical'
    detected_at_elapsed_minutes: int
    created_at: datetime
    observation: str
    predicted_observation: str | None
    time_to_breach_minutes: float | None
    confidence: str | None
    likely_root_cause: str | None
    recommended_action: str | None
    status: str  # 'Open' | 'Resolved'
    resolved_at_elapsed_minutes: int | None = None
    resolved_at: datetime | None = None
    human_decision: str | None = None  # 'Acknowledged' | 'Rejected'
    human_decision_at: datetime | None = None
    decided_by: str | None = None
    # Reasoning layer (app.dcu.dcu_llm_agent) - urgency/operational_impact are
    # new; likely_root_cause/recommended_action above are now ALSO populated
    # by this layer instead of a fixed inline template. reasoning_source is
    # the honest record of which path produced them ('static' template or a
    # real 'llm' call), set by the agent itself, never guessed.
    urgency: str | None = None
    operational_impact: str | None = None
    reasoning_source: str | None = None
    # Which DCU this alert belongs to (e.g. 'DCU-1') - a first-class column,
    # not derived by parsing entity_id, so a furnace/fractionator alert
    # (which has no drum-letter to fall back on) stays identifiable even if
    # a UI strips the unit prefix from entity_id for display.
    unit_id: str | None = None


@dataclass
class DcuMlPrediction:
    entity_id: str
    cycle_id: str | None
    predicted_at: datetime
    elapsed_minutes: int
    predicted_class: str
    class_probabilities: dict = field(default_factory=dict)
    model_version: str = ''
