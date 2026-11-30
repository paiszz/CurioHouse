"""Typed exceptions for the CurioHouse worker foundation."""


class WorkerError(Exception):
    """Base error for worker execution."""


class LeaseLostError(WorkerError):
    """Raised when the worker no longer owns the lease for a running job."""


class RetryableJobError(WorkerError):
    """Raised when a job fails due to a transient error and may be retried."""


class PermanentJobError(WorkerError):
    """Raised when a job fails permanently and must not be retried."""


class JobTimeoutError(RetryableJobError):
    """Raised when job execution exceeds its configured timeout."""


class ProcessTerminationError(WorkerError):
    """Raised when a child process tree cannot be confirmed terminated (fail-closed).

    Intentionally NOT a RetryableJobError so poller quarantines the worker instead
    of immediately requeuing the job while an orphan process may still be running.
    """


class UnknownJobTypeError(PermanentJobError):
    """Raised when the dispatcher receives an unsupported job_type."""
