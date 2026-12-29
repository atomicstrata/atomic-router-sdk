"""Read-only reachability check, with no inference or credentials in output."""

import argparse
import sys

import httpx

from . import router_http_client


def main() -> int:
    parser = argparse.ArgumentParser(prog="python -m atomic_router")
    parser.add_argument("command", choices=("doctor", "models"))
    parser.add_argument("--app", required=True)
    args = parser.parse_args()
    try:
        with router_http_client(app=args.app, stage="diagnose", timeout=10) as client:
            with client.stream("GET", "models") as response:
                response.raise_for_status()
                response.read()
                data = response.json()["data"]
            if not isinstance(data, list):
                raise TypeError
            ids = [item["id"] for item in data]
            if not all(
                isinstance(item, str) and item and item.isprintable() for item in ids
            ):
                raise ValueError
    except httpx.HTTPStatusError as error:
        print(f"Router HTTP {error.response.status_code}", file=sys.stderr)
        return 1
    except (httpx.HTTPError, TypeError, ValueError, KeyError):
        print(
            "Check Router configuration, connectivity and inventory format",
            file=sys.stderr,
        )
        return 1
    if args.command == "doctor":
        print(f"Router inventory reachable: {len(ids)} model(s). Inference untested.")
    else:
        print(*ids, sep="\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
