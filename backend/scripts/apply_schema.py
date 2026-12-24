"""Apply the PostgreSQL schema in backend/app/db/schema.sql."""

from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv
import psycopg

ROOT = Path(__file__).resolve().parents[2]
SCHEMA_PATH = ROOT / "backend" / "app" / "db" / "schema.sql"


def main() -> None:
    load_dotenv(ROOT / "backend" / ".env")
    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        raise SystemExit("DATABASE_URL is required (set it in backend/.env or the environment).")
    schema = SCHEMA_PATH.read_text(encoding="utf-8")
    with psycopg.connect(database_url) as connection:
        connection.execute(schema, prepare=False)
    print("Schema applied successfully.")


if __name__ == "__main__":
    main()
