// Client for the DCU (Delayed Coker Unit) backend routes (/api/dcu/*) -
// fully independent of this file's Pharma counterpart (lib/api.ts) except
// for the shared, generic fetchJson/postJson HTTP plumbing (session-cookie
// handling, 401 redirect) - no Pharma types or data flow through here.

import { fetchJson, postJson, deleteJson, streamCopilotMessage, type CopilotHistoryTurn, type CopilotStreamHandlers } from './api';

export interface DcuEntity {
  entity_id: string;
  kind: 'furnace' | 'fractionator' | 'drum';
  phase: string;
  status: 'Running' | 'Completed';
  elapsed_minutes: number;
  target_duration_minutes: number | null;
  cycle_id?: string;
  cycle_number?: number;
  fault_label?: string;
  unit_id?: string;
}

export interface DcuParameterConfig {
  key: string;
  label: string;
  unit: string;
  source_type: 'sensor' | 'calculated' | 'lab';
  reference_range: { min: number; max: number } | null;
}

export interface DcuTelemetryPoint {
  elapsed_minutes: number;
  recorded_at: string;
  parameters: Record<string, number>;
}

export interface DcuMlPredictionSummary {
  predicted_class: string;
  class_probabilities: Record<string, number>;
  predicted_at?: string;
  model_version?: string;
}

export interface DcuParameterAssessment {
  parameter: string;
  source: 'dcu_parameter' | 'dcu_ml_classifier';
  trigger_type: string;
  severity: 'Warning' | 'Critical';
  observation: string;
  predicted_observation: string | null;
  time_to_breach_minutes: number | null;
  confidence: string | null;
  likely_root_cause: string | null;
  recommended_action: string | null;
  urgency: string | null;
  operational_impact: string | null;
  reasoning_source: 'static' | 'llm' | null;
}

export interface DcuEntityTelemetryResponse {
  entity: DcuEntity;
  points: DcuTelemetryPoint[];
  latest_ml_prediction: DcuMlPredictionSummary | null;
  // Mirrors the reasoning already generated for this entity's open dcu_alerts
  // rows (app.dcu.dcu_llm_agent, via alert_service.py) - alert-gated, so this
  // is empty whenever nothing is currently deviating. No separate LLM call.
  assessments: DcuParameterAssessment[];
}

export interface DcuKpiSnapshot {
  fresh_feed_throughput_tph: number | null;
  coke_yield_pct: number | null;
  drum_cycle_time_hours: number | null;
  drum_utilization_pct: number | null;
  furnace_efficiency_pct: number | null;
  coke_off_spec_rate_pct: number | null;
}

export interface DcuDrumKpiSnapshot {
  coke_yield_pct: number | null;
  drum_cycle_time_hours: number | null;
  drum_utilization_pct: number | null;
  coke_off_spec_rate_pct: number | null;
}

export interface DcuPeriodKpi {
  period_label: string;
  cycle_count: number;
  coke_yield_pct: number | null;
  drum_cycle_time_hours: number | null;
  drum_utilization_pct: number | null;
  coke_off_spec_rate_pct: number | null;
}

export interface DcuKpisResponse {
  plant: DcuKpiSnapshot;
  by_drum: Record<string, DcuDrumKpiSnapshot>;
  kpi_by_period: { month: DcuPeriodKpi; day: DcuPeriodKpi; shift: DcuPeriodKpi };
}

export interface DcuCycle {
  cycle_id: string;
  drum_id: string;
  unit_id?: string;
  cycle_number: number;
  phase: string;
  status: 'Running' | 'Completed';
  started_at: string;
  completed_at: string | null;
  target_duration_minutes: number;
  elapsed_minutes: number;
  fault_label: string;
  fresh_feed_processed_tons: number | null;
  coke_produced_tons: number | null;
}

export interface DcuLabResult {
  sulphur_pct: number;
  metals_ppm: number;
  vcm_pct: number;
  moisture_pct: number;
  off_spec: boolean;
  measured_at: string;
}

export interface DcuCycleDetail {
  cycle: DcuCycle;
  lab_result: DcuLabResult | null;
  latest_ml_prediction: DcuMlPredictionSummary | null;
}

export interface DcuAlert {
  alert_id: string;
  entity_id: string;
  parameter: string;
  source: 'dcu_parameter' | 'dcu_ml_classifier' | 'dcu_kpi_prediction';
  trigger_type: string;
  severity: 'Warning' | 'Critical';
  detected_at_elapsed_minutes: number;
  created_at: string;
  observation: string;
  predicted_observation: string | null;
  time_to_breach_minutes: number | null;
  confidence: string | null;
  likely_root_cause: string | null;
  recommended_action: string | null;
  status: 'Open' | 'Resolved';
  resolved_at_elapsed_minutes: number | null;
  resolved_at: string | null;
  human_decision: 'Acknowledged' | 'Rejected' | null;
  human_decision_at: string | null;
  decided_by: string | null;
  urgency: string | null;
  operational_impact: string | null;
  reasoning_source: 'static' | 'llm' | null;
  // Which DCU this alert belongs to (e.g. 'DCU-1') - a first-class field, not
  // derived from entity_id, so a furnace/fractionator alert (no drum-letter
  // to fall back on) stays identifiable even if the UI strips the unit
  // prefix from entity_id for display elsewhere.
  unit_id: string | null;
}

export function fetchDcuUnits(): Promise<string[]> {
  return fetchJson('/dcu/units');
}

// --- Settings: create/delete a DCU unit ---
// DCU units don't "complete" the way a Pharma batch does, so (unlike
// Pharma's purely in-memory running batches) a manually-created unit is
// recorded in dcu_units and restored across a backend restart - see
// app.dcu.registry.DcuRegistry.seed_defaults.

export interface DcuUnitDetail {
  unit_id: string;
  source: 'auto' | 'manual';
}

export function fetchDcuUnitsDetail(): Promise<DcuUnitDetail[]> {
  return fetchJson('/dcu/units/detail');
}

export interface DcuCreateUnitResponse {
  unit_id: string;
  entities: DcuEntity[];
}

export function createDcuUnit(drumAFault?: string, drumBFault?: string): Promise<DcuCreateUnitResponse> {
  return postJson('/dcu/units', { drum_a_fault: drumAFault || null, drum_b_fault: drumBFault || null });
}

export function deleteDcuUnit(unitId: string): Promise<{ deleted: string }> {
  return deleteJson(`/dcu/units/${unitId}`);
}

export interface DcuAiMode {
  mode: 'static' | 'agent_llm';
}

export function fetchDcuAiMode(): Promise<DcuAiMode> {
  return fetchJson('/dcu/ai-mode');
}

export function setDcuAiMode(mode: 'static' | 'agent_llm'): Promise<DcuAiMode> {
  return postJson('/dcu/ai-mode', { mode });
}

export function fetchDcuEntities(unitId?: string): Promise<DcuEntity[]> {
  const query = unitId ? `?unit_id=${unitId}` : '';
  return fetchJson(`/dcu/entities${query}`);
}

// --- Settings: force a specific fault onto a drum's NEXT cycle ---
// DCU's drums auto-start/restart their own cycles forever with no gap for a
// human to fill (unlike Pharma, which needs manual batch creation to have a
// scenario to look at) - this is the DCU equivalent of Pharma's Settings
// page: seed a specific scenario on demand, one-shot, on top of what's
// already running automatically.

export function fetchDcuForceableFaults(): Promise<string[]> {
  return fetchJson('/dcu/faults');
}

export interface DcuForceFaultResponse {
  drum_id: string;
  forced_fault: string;
}

export function forceDcuNextFault(drumId: string, faultLabel: string): Promise<DcuForceFaultResponse> {
  return postJson(`/dcu/entities/${drumId}/force-fault`, { fault_label: faultLabel });
}

export function fetchDcuParameterConfig(): Promise<DcuParameterConfig[]> {
  return fetchJson('/dcu/parameters/config');
}

export function fetchDcuEntityTelemetry(entityId: string, sinceElapsedMinutes?: number): Promise<DcuEntityTelemetryResponse> {
  const query = sinceElapsedMinutes !== undefined ? `?since_elapsed_minutes=${sinceElapsedMinutes}` : '';
  return fetchJson(`/dcu/entities/${entityId}/telemetry${query}`);
}

export function fetchDcuGoldenContext(
  drumId: string, sinceElapsedMinutes?: number,
): Promise<{ points: DcuGoldenCyclePoint[] }> {
  const query = sinceElapsedMinutes !== undefined ? `?since_elapsed_minutes=${sinceElapsedMinutes}` : '';
  return fetchJson(`/dcu/entities/${drumId}/golden-context${query}`);
}

export interface DcuParameterPredictionResponse {
  available: boolean;
  parameters: Record<string, number> | null;
}

export function fetchDcuParameterPrediction(entityId: string): Promise<DcuParameterPredictionResponse> {
  return fetchJson(`/dcu/entities/${entityId}/parameter-prediction`);
}

export interface DcuKpiAssessment {
  severity: 'Warning' | 'Critical';
  observation: string;
  likely_root_cause: string | null;
  recommended_action: string | null;
  urgency: string | null;
  operational_impact: string | null;
  reasoning_source: 'static' | 'llm' | null;
}

export interface DcuKpiPredictionValue {
  predicted: number;
  ci_low: number;
  ci_high: number;
  confidence: 'Low' | 'Medium' | 'High';
  // Present only while this KPI has a matching open dcu_kpi_prediction alert
  // - mirrors that alert's reasoning (app.dcu.dcu_llm_agent), alert-gated.
  assessment?: DcuKpiAssessment;
}

export interface DcuKpiPredictionQuality {
  off_spec_predicted: boolean;
  quality_margin_pct: number;
  confidence: 'Low' | 'Medium' | 'High';
  assessment?: DcuKpiAssessment;
}

export interface DcuKpiPrediction {
  coke_yield_pct: DcuKpiPredictionValue;
  drum_cycle_time_hours: DcuKpiPredictionValue;
  drum_utilization_pct: DcuKpiPredictionValue;
  furnace_efficiency_pct: DcuKpiPredictionValue;
  sulphur_pct: DcuKpiPredictionValue;
  vcm_pct: DcuKpiPredictionValue;
  quality: DcuKpiPredictionQuality;
}

export interface DcuKpiPredictionResponse {
  available: boolean;
  kpis: DcuKpiPrediction | null;
}

export function fetchDcuKpiPrediction(drumId: string): Promise<DcuKpiPredictionResponse> {
  return fetchJson(`/dcu/entities/${drumId}/kpi-prediction`);
}

export function fetchDcuKpis(unitId?: string): Promise<DcuKpisResponse> {
  const query = unitId ? `?unit_id=${unitId}` : '';
  return fetchJson(`/dcu/kpis${query}`);
}

export function fetchDcuCycles(drumId?: string, limit = 50): Promise<DcuCycle[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (drumId) params.set('drum_id', drumId);
  return fetchJson(`/dcu/cycles?${params.toString()}`);
}

export function fetchDcuCycleDetail(cycleId: string): Promise<DcuCycleDetail> {
  return fetchJson(`/dcu/cycles/${cycleId}`);
}

export function fetchDcuCycleTelemetry(cycleId: string): Promise<{ points: DcuGoldenCyclePoint[] }> {
  return fetchJson(`/dcu/cycles/${cycleId}/telemetry`);
}

export function fetchDcuAlerts(status?: string): Promise<DcuAlert[]> {
  const query = status ? `?status=${status}` : '';
  return fetchJson(`/dcu/alerts${query}`);
}

export interface DcuAlertCounts {
  new: number;
  acknowledged: number;
  rejected: number;
  resolved: number;
  critical_open: number;
  oldest_critical_open_created_at: string | null;
  sources: string[];
  units: string[];
}

export interface DcuAlertSearchResponse {
  items: DcuAlert[];
  total: number;
  counts: DcuAlertCounts;
}

export interface DcuAlertSearchParams {
  viewStatus?: 'New' | 'Acknowledged' | 'Rejected' | 'Resolved';
  severity?: 'Critical' | 'Warning';
  source?: string;
  unitId?: string;
  page: number;
  pageSize: number;
}

// Server-side-filtered + paged alert search (GET /api/dcu/alerts/search) -
// unlike fetchDcuAlerts above (which the live dashboard pages poll for just
// a handful of 'Open' alerts), this is what lets the Alert Inbox's table
// poll every 3s without re-transferring the full, multi-paragraph-per-row
// alert history on every tick.
export function searchDcuAlerts(params: DcuAlertSearchParams): Promise<DcuAlertSearchResponse> {
  const query = new URLSearchParams({ page: String(params.page), page_size: String(params.pageSize) });
  if (params.viewStatus) query.set('view_status', params.viewStatus);
  if (params.severity) query.set('severity', params.severity);
  if (params.unitId) query.set('unit_id', params.unitId);
  if (params.source) query.set('source', params.source);
  return fetchJson(`/dcu/alerts/search?${query.toString()}`);
}

export function acknowledgeDcuAlert(alertId: string): Promise<DcuAlert> {
  return postJson(`/dcu/alerts/${alertId}/acknowledge`);
}

export function rejectDcuAlert(alertId: string): Promise<DcuAlert> {
  return postJson(`/dcu/alerts/${alertId}/reject`);
}

export interface DcuGoldenCycleScoreComponent {
  value: number;
  normalized: number;
  beats_pct_of_others: number;
}

export interface DcuGoldenCycleScoreBreakdown {
  weights: Record<string, number>;
  composite_score: number;
  candidates_considered: number;
  candidates_eligible: number;
  candidates_disqualified_off_spec: number;
  components: {
    coke_yield_pct: DcuGoldenCycleScoreComponent;
    drum_utilization_pct: DcuGoldenCycleScoreComponent;
    furnace_efficiency_pct: DcuGoldenCycleScoreComponent;
    quality_margin_pct: DcuGoldenCycleScoreComponent;
  };
}

export interface DcuGoldenCyclePoint {
  elapsed_minutes: number;
  parameters: Record<string, number>;
}

export interface DcuGoldenCycleResponse {
  cycle: DcuCycle;
  lab_result: DcuLabResult | null;
  points: DcuGoldenCyclePoint[];
  kpis: DcuKpiSnapshot;
  filling_window: { start_minute: number; end_minute: number };
  selected_at: string;
  score: number;
  score_breakdown: DcuGoldenCycleScoreBreakdown;
}

export function fetchDcuGoldenCycle(): Promise<DcuGoldenCycleResponse> {
  return fetchJson('/dcu/golden-cycle');
}

// --- DCU AI Assistant (backend/app/dcu/copilot) ---
// Conversational chat over DCU's own drums/units - independent of Pharma's
// AI Copilot (own agent, own tools, own conversation store). Reuses
// streamCopilotMessage's generic abort/idle-timeout/fetch-streaming
// plumbing (zero Pharma business logic in it), pointed at DCU's own endpoint.

export function streamDcuCopilotMessage(
  message: string,
  conversationId: string | null,
  persona: string,
  history: CopilotHistoryTurn[],
  handlers: CopilotStreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  return streamCopilotMessage(message, conversationId, persona, history, handlers, signal, '/dcu/copilot/chat');
}
