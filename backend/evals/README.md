# Offline reasoning evals

A small, **fully offline** regression guardrail for the two Digital Twin
reasoning agents' **static (deterministic) fallback** path:

- `app.live.llm_agent.generate_alert_reasoning` — process-parameter deviation alerts
- `app.live.kpi_llm_agent.generate_kpi_reasoning` — KPI final-outcome predictions

In **Static** AI mode (`app.live.ai_mode`, the default) both functions return
their deterministic template **before any Azure OpenAI client is constructed**,
so this harness runs with no Azure credentials, no network, and no DB — fast and
hermetic.

## What it checks

For every context in `golden_set.py` the eval asserts the invariants that must
hold regardless of prompt/template edits:

1. all required output fields are present,
2. `urgency` is one of `reasoning_common.URGENCY_LEVELS`,
3. `reasoning_source == 'static'` (proves no Azure call happened),
4. every string field is non-empty,
5. the expected urgency the static heuristic encodes (`expect_urgency`) still
   holds — this is what catches an accidental change to the
   severity/status → urgency mapping.

These are the regression guardrail for prompt / output-format changes: break the
fallback's shape or its urgency logic and a golden case fails.

## How to run

From the `backend/` directory, with its venv active:

```bash
# the whole suite (includes these evals)
python -m unittest discover -s tests

# just the eval
python -m unittest tests.test_static_reasoning_eval
```

## How to extend the golden set

Edit `evals/golden_set.py`:

- Add an entry to `ALERT_CONTEXTS` or `KPI_CONTEXTS`. Each entry is
  `{'name': <str>, 'context': <dict>, 'expect_urgency': <level>}`.
- `context` must be a minimal-but-valid input for that fallback path (see the
  inline key notes in `golden_set.py` — alert fallbacks need at least
  `severity`, `trigger_type`, `parameter_label`; KPI fallbacks need at least
  `status`, `kpi_label`, `deviation_pct`).
- `expect_urgency` must be one of `URGENCY_LEVELS`; set it to the urgency the
  static heuristic should produce for that context.

`tests/test_static_reasoning_eval.py` picks up new entries automatically — no
test code changes needed.

## Real LLM-mode eval (not offline)

`tests/test_static_reasoning_eval.py` contains a **skipped** placeholder,
`LiveLlmReasoningEvalTest`, documenting the real Agent-LLM-mode eval. That one
needs live `AZURE_OPENAI_*` credentials and a **labeled** dataset (contexts with
reference answers) so outputs can be scored for faithfulness and format
adherence (e.g. urgency exact-match plus an LLM-as-judge rubric for the prose
fields). It is intentionally excluded from the offline/CI run.
