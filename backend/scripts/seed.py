"""Idempotently load the local Twiggy Genie v1 JSON dataset into PostgreSQL."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import psycopg
from dotenv import load_dotenv
ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT / "data" / "extracted" / "twiggy_genie_v1"
ALLERGEN_ALIASES = {"peanuts": "peanut", "tree nuts": "tree_nut", "milk": "dairy"}


def normalize_allergens(values: list[str] | None) -> list[str]:
    return sorted({ALLERGEN_ALIASES.get(value.strip().lower(), value.strip().lower().replace(" ", "_")) for value in (values or []) if value.strip()})


def read_json(name: str) -> list[dict[str, Any]]:
    with (DATA_DIR / name).open(encoding="utf-8") as source:
        value = json.load(source)
    if not isinstance(value, list):
        raise ValueError(f"Expected a JSON array in {name}")
    return value


def seed(connection: psycopg.Connection[Any]) -> None:
    restaurants = read_json("restaurants.json")
    dishes = read_json("dishes.json")
    with connection.cursor() as cursor:
        for row in restaurants:
            cursor.execute(
                """INSERT INTO restaurants (id,name,city,cuisine,description,lat,lng,rating,open_hours,is_open,price_band)
                   VALUES (%(id)s,%(name)s,%(city)s,%(cuisine)s,%(description)s,%(lat)s,%(lng)s,%(rating)s,%(open_hours)s,%(is_open)s,%(price_band)s)
                   ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, city=EXCLUDED.city, cuisine=EXCLUDED.cuisine,
                   description=EXCLUDED.description, lat=EXCLUDED.lat, lng=EXCLUDED.lng, rating=EXCLUDED.rating,
                   open_hours=EXCLUDED.open_hours, is_open=EXCLUDED.is_open, price_band=EXCLUDED.price_band""",
                row,
            )
        for row in dishes:
            cursor.execute(
                """INSERT INTO dishes (id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,price,prep_minutes,rating)
                   VALUES (%(id)s,%(restaurant_id)s,%(name)s,%(veg_type)s,%(jain_friendly)s,%(spice_level)s,%(allergens)s,%(price)s,%(prep_minutes)s,%(rating)s)
                   ON CONFLICT (id) DO UPDATE SET restaurant_id=EXCLUDED.restaurant_id, name=EXCLUDED.name,
                   veg_type=EXCLUDED.veg_type, jain_friendly=EXCLUDED.jain_friendly, spice_level=EXCLUDED.spice_level,
                   allergens=EXCLUDED.allergens, price=EXCLUDED.price, prep_minutes=EXCLUDED.prep_minutes, rating=EXCLUDED.rating""",
                {**row, "allergens": normalize_allergens(row.get("allergens"))},
            )


def main() -> None:
    load_dotenv(ROOT / "backend" / ".env")
    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        raise SystemExit("DATABASE_URL is required (set it in backend/.env or the environment).")
    with psycopg.connect(database_url) as connection:
        seed(connection)
    print(f"Seeded {len(read_json('restaurants.json'))} restaurants and {len(read_json('dishes.json'))} dishes.")


if __name__ == "__main__":
    main()
