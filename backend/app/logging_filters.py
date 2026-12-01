import logging
import warnings


def suppress_sklearn_parallel_warning():
    """Silences scikit-learn's own internal `sklearn.utils.parallel`
    UserWarning (RandomForest.predict() on app.state's live model and app.
    live.kpi_prediction_agent's own, every tick, for every running batch) -
    see app.config.load_model for why this fires and why it's suppressed
    here rather than fixed at the source. Without this, it was flooding Log
    Analytics ingestion - the same concern SuppressHighFrequencyAccessLogs
    below exists for, just via warnings instead of a logging.Filter.

    `$`-anchored so a future scikit-learn module merely *starting* with this
    name (e.g. a hypothetical sklearn.utils.parallel_something) can't also
    get silently swallowed by this filter.
    """
    warnings.filterwarnings('ignore', category=UserWarning, module=r'sklearn\.utils\.parallel$')


class SuppressHighFrequencyAccessLogs(logging.Filter):
    """Drops uvicorn access-log lines for the GET endpoints polled every 3s
    by the live dashboard pages (KpiDeviationPrediction.tsx,
    ProcessMonitoring.tsx), to control Log Analytics ingestion volume.

    Scoped to GET only, so POST/DELETE requests on the same /api/live-batches
    path (create/stop/delete a batch) still log normally - only the
    repeated polling reads are silenced.
    """

    SUPPRESSED_PATH_PREFIXES = (
        '/api/kpi-prediction/',  # KpiDeviationPrediction.tsx poll
        '/api/live-batches',  # bare (KpiDeviationPrediction.tsx poll) + /{id}/telemetry (ProcessMonitoring.tsx poll)
    )

    def filter(self, record: logging.LogRecord) -> bool:
        if record.args and len(record.args) >= 3:
            method, path = record.args[1], record.args[2]
            if method == 'GET' and isinstance(path, str) and path.startswith(self.SUPPRESSED_PATH_PREFIXES):
                return False
        return True
