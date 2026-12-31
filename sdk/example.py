"""Fit a tiny regression model and record weights. Run with mlm run --human."""
import json
import os
import random
from mlm import Run


def train():
    random.seed(int(os.environ.get("MLM_SEED") or 42))
    samples = [((i - 50) / 50, random.uniform(-0.05, 0.05)) for i in range(101)]
    train_rows = [(x, 2 * x + 1 + noise) for i, (x, noise) in enumerate(samples) if i % 5]
    valid = [(x, 2 * x + 1 + noise) for i, (x, noise) in enumerate(samples) if not i % 5]
    a, b, rate = 0.0, 0.0, 0.15
    with Run(compact=True) as run:
        run.heartbeat(observed={"learning_rate": rate, "epochs": 20})
        for epoch in range(1, 21):
            errors = [(x, a * x + b - y) for x, y in train_rows]
            a -= rate * 2 * sum(x * e for x, e in errors) / len(errors)
            b -= rate * 2 * sum(e for _, e in errors) / len(errors)
            loss = sum((a * x + b - y) ** 2 for x, y in valid) / len(valid)
            checkpoint = None
            if epoch % 5 == 0:
                file = run.output / ("weights-%02d.json" % epoch)
                with file.open("x", encoding="utf-8") as stream:
                    json.dump({"slope": a, "intercept": b}, stream)
                checkpoint = run.checkpoint(file, epoch=epoch)
            run.log({"val_loss": loss}, epoch=epoch, checkpoint=checkpoint)
            print(f"Epoch {epoch}, validation MSE {loss:.6f}", flush=True)


if __name__ == "__main__":
    if "MLM_OUTPUT" not in os.environ:
        raise SystemExit("Use the managed launch in README.md to create a fresh output folder.")
    train()
