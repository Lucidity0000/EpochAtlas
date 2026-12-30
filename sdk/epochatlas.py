"""Public Python API for EpochAtlas. Existing scripts may continue to import mlm."""
if __package__:
    from .mlm import Run, replay
else:
    from mlm import Run, replay

__all__ = ["Run", "replay"]
