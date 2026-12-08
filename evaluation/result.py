"""Return an evaluation submission's public result as JSON."""

import argparse
import json
import time
from urllib.request import Request, urlopen


URL = "https://woderine.github.io/disruption-result/evaluation/results.json"


def result(payload, number):
    report_id = f"pr-{number}"
    state = next((row for row in payload["submissions"] if row["number"] == number), None)
    report = next((row for row in payload["reports"] if row["id"] == report_id), None)
    comparisons = [row for row in payload["comparisons"] if report_id in (row["left_id"], row["right_id"])]
    return dict(protocol=payload["protocol"], submission=number, state=state["state"] if state else "queued",
                report=report, comparisons=comparisons)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("submission", type=int, help="GitHub pull request number")
    parser.add_argument("--wait", type=int, default=0, help="Seconds to wait while queued or awaiting approval")
    args = parser.parse_args()
    if args.submission < 1 or args.wait < 0:
        parser.error("Expected a positive submission number and non-negative wait time")
    stop = time.monotonic() + args.wait
    while True:
        request = Request(URL + f"?submission={args.submission}", headers={"Cache-Control": "no-cache"})
        with urlopen(request, timeout=30) as stream:
            output = result(json.load(stream), args.submission)
        if output["state"] not in ("queued", "waiting") or time.monotonic() >= stop:
            print(json.dumps(output, ensure_ascii=True, indent=2))
            return
        time.sleep(min(30, max(0, stop-time.monotonic())))


if __name__ == "__main__":
    main()
