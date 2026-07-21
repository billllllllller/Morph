from __future__ import annotations

import argparse

import uvicorn

from .app import create_app


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the Sentra/Morph decision bridge")
    subparsers = parser.add_subparsers(dest="command", required=True)
    serve = subparsers.add_parser("serve", help="Run the bridge HTTP API and coordinator")
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", default=8790, type=int)
    args = parser.parse_args()

    if args.command == "serve":
        uvicorn.run(create_app(), host=args.host, port=args.port)


if __name__ == "__main__":
    main()

