"""Measure MCP text, excluding transport and model-specific prompt wrappers."""
import json
from statistics import median
import sys

import tiktoken

encoding = tiktoken.get_encoding("o200k_base")
with open(sys.argv[1], encoding="utf-8") as stream:
    rows = json.load(stream)
assert [row["profile"] for row in rows] == ["clean", "dense-resolved", "dense-unresolved", "scale"]
savings, flows, planning, regressions = [], [], [], []


def tokens(text):
    return len(encoding.encode_ordinary(text))


for row in rows:
    name = row["profile"]
    if name != "scale":
        base, current = [[tokens(v) for v in row[k]] for k in ["history", "current"]]
        print(name, base, current, "investigation replies", list(map(tokens, row["investigation"])))
        # An outdated-only query has different answers. Exclude it from savings.
        if name != "dense-unresolved":
            savings.extend(1 - current[i] / base[i] for i in range(2))
            totals = [sum(side) - side[2] for side in (base, current)]
            flows.append(1 - totals[1] / totals[0])
            for i, view in enumerate(["history", "current"]):
                trace = row["planning"][view]
                replies = sum(tokens(event["text"]) for event in trace)
                inputs = sum(tokens(event["args"]) for event in trace)
                totals[i] += replies
                print(view, "extra planning calls", len(trace), "arguments", inputs, "replies", replies, "total replies", totals[i])
            planning.append(1 - totals[1] / totals[0])
    p95 = {}
    for key, numbers in row["times"].items():
        assert len(numbers) == 30
        p95[key] = sorted(numbers)[28]
        print(name, key, "p50/p95 ms", round(median(numbers), 3), round(p95[key], 3))
    if p95["current"] > 1.1 * p95["history"]:
        regressions.append(name)
print("median search saving", median(savings), "clean retrieval flow saving", median(flows),
      "through planning", median(planning))
assert median(savings) >= .60 and median(flows) >= .40 and median(planning) >= .40
assert not regressions, regressions
