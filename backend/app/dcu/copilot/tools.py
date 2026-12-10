"""Tool (function-calling) schemas exposed to the DCU Copilot's LLM, plus the
name -> app.dcu.copilot.data_access function dispatch table used to actually
execute a call the model requests. Mirrors app.copilot.tools' exact
mechanical schema-to-LangChain-tool derivation (own copy, not an import -
that logic lives behind underscore-prefixed, module-private names there, not
meant for cross-package reuse), scoped to DCU's own tools.
"""
import inspect
from typing import Literal

from pydantic import BaseModel, Field, create_model

from app.dcu.copilot import data_access

TOOL_SCHEMAS = [
    {
        'type': 'function',
        'function': {
            'name': 'get_fleet_overview',
            'description': (
                'THE STARTING POINT for any broad or multi-drum question - "what\'s running", "which drum '
                'needs attention", "any critical faults", comparisons across drums, etc. Returns every drum\'s '
                'status, a condensed KPI-prediction status, and its top open alerts in ONE call. Always try '
                'this first before reaching for any of the single-drum tools below.'
            ),
            'parameters': {
                'type': 'object',
                'properties': {'unit_id': {'type': 'string', 'description': 'Optional DCU unit id (e.g. "DCU-1") to filter by.'}},
                'required': [],
            },
        },
    },
    {
        'type': 'function',
        'function': {
            'name': 'get_drum_status',
            'description': 'Get one specific, already-identified drum\'s current status: phase, elapsed/target minutes, cycle number, fault label. Prefer get_fleet_overview unless you already know the exact drum id you need.',
            'parameters': {
                'type': 'object',
                'properties': {'drum_id': {'type': 'string'}},
                'required': ['drum_id'],
            },
        },
    },
    {
        'type': 'function',
        'function': {
            'name': 'get_latest_kpi_prediction',
            'description': (
                'Get the FULL KPI Prediction model forecast (Coke Yield, Drum Cycle Time, Drum Utilization, '
                'Furnace Efficiency, Sulphur%/VCM% and derived Coke Quality, each with a confidence level) for '
                'ONE specific, already-identified drum\'s current cycle. Only call when the user wants the '
                'detailed forecast for a particular drum - get_fleet_overview already has a condensed status.'
            ),
            'parameters': {
                'type': 'object',
                'properties': {'drum_id': {'type': 'string'}},
                'required': ['drum_id'],
            },
        },
    },
    {
        'type': 'function',
        'function': {
            'name': 'get_latest_parameter_prediction',
            'description': (
                'Get the Parameter Prediction model\'s 30-min-ahead forecast for all 12 process parameters '
                'this drum\'s unit exposes. Only call for a drum the user is specifically asking about forecasted '
                'parameter trends for.'
            ),
            'parameters': {
                'type': 'object',
                'properties': {'drum_id': {'type': 'string'}},
                'required': ['drum_id'],
            },
        },
    },
    {
        'type': 'function',
        'function': {
            'name': 'get_ml_fault_prediction',
            'description': 'Get the fault RandomForestClassifier\'s current read for ONE specific drum - which of the 6 fault classes (including Normal) it thinks is most likely right now, with class probabilities.',
            'parameters': {
                'type': 'object',
                'properties': {'drum_id': {'type': 'string'}},
                'required': ['drum_id'],
            },
        },
    },
    {
        'type': 'function',
        'function': {
            'name': 'get_active_alerts',
            'description': (
                'Get the FULL open (unresolved) alert detail for ONE specific drum (and its unit\'s furnace/'
                'fractionator). get_fleet_overview already includes each drum\'s top 2 alerts - only call this '
                'if you need every open alert for one particular drum.'
            ),
            'parameters': {
                'type': 'object',
                'properties': {'drum_id': {'type': 'string'}},
                'required': ['drum_id'],
            },
        },
    },
    {
        'type': 'function',
        'function': {
            'name': 'get_recent_telemetry',
            'description': (
                'Get the trailing window of raw sensor readings for ONE specific entity (a drum id, or its '
                'unit\'s furnace/fractionator entity id). Only call when the user explicitly asks about raw '
                'parameter trends/actual sensor values over time.'
            ),
            'parameters': {
                'type': 'object',
                'properties': {
                    'entity_id': {'type': 'string'},
                    'minutes': {'type': 'integer', 'description': 'How many trailing minutes to return (default 10).'},
                },
                'required': ['entity_id'],
            },
        },
    },
    {
        'type': 'function',
        'function': {
            'name': 'get_golden_cycle_kpis',
            'description': 'Get the automatically-selected best-performing historical drum cycle\'s own KPIs - the reference point for "how does this compare to a normal/ideal cycle" questions.',
            'parameters': {'type': 'object', 'properties': {}, 'required': []},
        },
    },
    {
        'type': 'function',
        'function': {
            'name': 'get_recent_completed_cycles',
            'description': (
                'Get the most recent COMPLETED drum cycles (newest first), with each one\'s duration, fault '
                'label, and coke yield. THE STARTING POINT for any "was the last cycle slower/different" or '
                '"why was yield lower" style question - gives real numbers to compare against, so you draw the '
                'comparison yourself instead of guessing. Follow up with get_cycle_detail on whichever specific '
                'cycle_id turns out to matter.'
            ),
            'parameters': {
                'type': 'object',
                'properties': {
                    'drum_id': {'type': 'string', 'description': 'Optional - restrict to one drum.'},
                    'unit_id': {'type': 'string', 'description': 'Optional - restrict to one unit.'},
                    'limit': {'type': 'integer', 'description': 'How many recent completed cycles to return (default 5).'},
                },
                'required': [],
            },
        },
    },
    {
        'type': 'function',
        'function': {
            'name': 'get_cycle_detail',
            'description': (
                'Get full detail for ONE specific already-identified completed cycle: its outcome, lab result, '
                'and any alerts that were ACTUALLY raised on it at the time (real root causes, not a guess). An '
                'empty alert list is a genuine answer, not missing data - some historical cycles were generated '
                'in bulk rather than run live and genuinely have nothing logged; say so plainly rather than '
                'inventing a cause. Call get_recent_completed_cycles first to find the right cycle_id.'
            ),
            'parameters': {
                'type': 'object',
                'properties': {'cycle_id': {'type': 'string'}},
                'required': ['cycle_id'],
            },
        },
    },
]

TOOL_DISPATCH = {
    'get_fleet_overview': data_access.get_fleet_overview,
    'get_drum_status': data_access.get_drum_status,
    'get_latest_kpi_prediction': data_access.get_latest_kpi_prediction,
    'get_latest_parameter_prediction': data_access.get_latest_parameter_prediction,
    'get_ml_fault_prediction': data_access.get_ml_fault_prediction,
    'get_active_alerts': data_access.get_active_alerts,
    'get_recent_telemetry': data_access.get_recent_telemetry,
    'get_golden_cycle_kpis': data_access.get_golden_cycle_kpis,
    'get_recent_completed_cycles': data_access.get_recent_completed_cycles,
    'get_cycle_detail': data_access.get_cycle_detail,
}

_JSON_TYPE_TO_PY = {'string': str, 'integer': int, 'number': float, 'boolean': bool}


def _args_model_for(name: str, params: dict, func) -> type[BaseModel]:
    properties = params.get('properties', {})
    required = set(params.get('required', []))
    sig_params = inspect.signature(func).parameters
    fields = {}
    for prop_name, prop in properties.items():
        py_type = Literal[tuple(prop['enum'])] if 'enum' in prop else _JSON_TYPE_TO_PY[prop['type']]
        description = prop.get('description')
        if prop_name in required:
            fields[prop_name] = (py_type, Field(description=description))
        else:
            default = sig_params[prop_name].default
            fields[prop_name] = (py_type | None, Field(default=default, description=description))
    return create_model(f'{name}_Args', **fields)


def _build_langchain_tools() -> list:
    from langchain_core.tools import StructuredTool

    tools = []
    for schema in TOOL_SCHEMAS:
        fn_schema = schema['function']
        func = TOOL_DISPATCH[fn_schema['name']]
        tools.append(StructuredTool.from_function(
            func=func,
            name=fn_schema['name'],
            description=fn_schema['description'],
            args_schema=_args_model_for(fn_schema['name'], fn_schema['parameters'], func),
        ))
    return tools


LANGCHAIN_TOOLS = _build_langchain_tools()
