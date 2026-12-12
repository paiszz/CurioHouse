"""Typed exceptions for the CurioHouse worker foundation."""


class WorkerError(Exception):
    """Base error for worker execution."""


class LeaseLostError(WorkerError):
    """Raised when the worker no longer owns the lease or fencing token for a running job."""


class ResourceQuarantinedError(WorkerError):
    """Raised when `heavy_compute` is quarantined or a quarantine ID was already cleared."""


class FinalizationConflictError(WorkerError):
    """Raised on cross-outcome finalization conflict (`CONFLICT_ALREADY_FINALIZED`)."""


class RetryableJobError(WorkerError):
    """Raised when a job fails due to a transient error and may be retried."""


class TransientNetworkError(RetryableJobError):
    """Raised on transient HTTP/network timeout, connection error, or 502/503/504/429."""


class PermanentJobError(WorkerError):
    """Raised when a job fails permanently and must not be retried."""


class RpcCategoryMismatchError(PermanentJobError):
    """Raised when a light RPC is called for a heavy job (`CONFLICT_USE_HEAVY_*_RPC`)."""


class ValidationFailedError(PermanentJobError):
    """Raised when AI/job output fails schema validation (strictly 0 retries)."""


class JobTimeoutError(RetryableJobError):
    """Raised when job execution exceeds its configured timeout."""


class ProcessTerminationError(WorkerError):
    """Raised when a child process tree cannot be confirmed terminated (fail-closed).

    Intentionally NOT a RetryableJobError so poller quarantines the worker instead
    of immediately requeuing the job while an orphan process may still be running.
    """


class UnknownJobTypeError(PermanentJobError):
    """Raised when the dispatcher receives an unsupported job_type."""
