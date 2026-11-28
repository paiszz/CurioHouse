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


class UnknownJobTypeError(PermanentJobError):
    """Raised when the dispatcher receives an unsupported job_type."""
