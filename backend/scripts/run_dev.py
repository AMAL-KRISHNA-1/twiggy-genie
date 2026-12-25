"""Launch Uvicorn with psycopg's required selector loop on Windows."""
from __future__ import annotations

import asyncio
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

if os.name == "nt":
    asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())

import uvicorn  # noqa: E402

sys.path.insert(0, str(ROOT / "backend"))

if __name__ == "__main__":
    config = uvicorn.Config("app.main:app", host="127.0.0.1", port=8000, loop="none")
    server = uvicorn.Server(config)
    asyncio.run(server.serve())
