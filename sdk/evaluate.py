"""Evaluate the example.py linear model on numeric prompts. No dependencies."""
import argparse
import json
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    for option in ("checkpoint", "prompts", "output"):
        parser.add_argument("--" + option, type=Path, required=True)
    args = parser.parse_args()
    weights = json.loads(args.checkpoint.read_text(encoding="utf-8"))
    with args.prompts.open(encoding="utf-8") as samples, (args.output / "predictions.jsonl").open("x", encoding="utf-8") as output:
        for line in samples:
            row = json.loads(line)
            answer = round(float(row["prompt"]) * weights["slope"] + weights["intercept"])
            print(json.dumps({"id": row["id"], "prediction": answer}), file=output)


if __name__ == "__main__":
    main()
