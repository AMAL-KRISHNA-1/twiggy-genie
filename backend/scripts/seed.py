"""Idempotently load the local Twiggy Genie v1 JSON dataset into PostgreSQL."""

from __future__ import annotations

import argparse
import json
import os
from collections import Counter
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT / "data" / "extracted" / "twiggy_genie_v1"
ALLERGEN_ALIASES = {"peanuts": "peanut", "tree nuts": "tree_nut", "milk": "dairy"}
RESTAURANT_FIELDS = {
    "id", "name", "city", "cuisine", "description", "lat", "lng", "rating",
    "open_hours", "is_open", "price_band",
}
DISH_FIELDS = {
    "id", "restaurant_id", "name", "veg_type", "jain_friendly", "spice_level",
    "allergens", "price", "prep_minutes", "rating",
}


def normalize_allergen(value: str) -> str:
    """Return the canonical lowercase, underscore-separated allergen name."""
    cleaned = "_".join(value.strip().lower().replace("-", " ").split())
    return ALLERGEN_ALIASES.get(cleaned.replace("_", " "), cleaned)


def normalize_allergens(values: list[str] | None) -> list[str]:
    return sorted({normalize_allergen(value) for value in (values or []) if value.strip()})


def read_json(name: str) -> list[dict[str, Any]]:
    with (DATA_DIR / name).open(encoding="utf-8") as source:
        value = json.load(source)
    if not isinstance(value, list):
        raise ValueError(f"Expected a JSON array in {name}")
    return value


def validate_rows(
    rows: list[dict[str, Any]], *, kind: str, prefix: str, id_width: int,
    expected_count: int, fields: set[str]
) -> tuple[int, int]:
    ids = [row.get("id") for row in rows]
    expected_ids = {f"{prefix}{number:0{id_width}d}" for number in range(1, expected_count + 1)}
    missing = sorted(expected_ids - set(ids))
    duplicates = sorted(value for value, count in Counter(ids).items() if count > 1)
    invalid = [str(value) for value in ids if value not in expected_ids]
    missing_fields = sorted({field for row in rows for field in fields - set(row)})
    if len(rows) != expected_count or missing or duplicates or invalid or missing_fields:
        raise ValueError(
            f"{kind} validation failed: rows={len(rows)} (expected {expected_count}), "
            f"missing IDs={missing[:10]}, duplicate IDs={duplicates[:10]}, "
            f"unexpected IDs={invalid[:10]}, missing fields={missing_fields}"
        )
    return len(missing), len(duplicates)


def dry_run() -> None:
    restaurants = read_json("restaurants.json")
    dishes = read_json("dishes.json")
    validate_rows(restaurants, kind="restaurants", prefix="R", id_width=3, expected_count=120, fields=RESTAURANT_FIELDS)
    validate_rows(dishes, kind="dishes", prefix="D", id_width=4, expected_count=3000, fields=DISH_FIELDS)
    restaurant_ids = {row["id"] for row in restaurants}
    dangling = sorted({row["restaurant_id"] for row in dishes} - restaurant_ids)
    if dangling:
        raise ValueError(f"Dishes reference missing restaurants: {dangling[:10]}")

    allergen_values = [allergen for row in dishes for allergen in (row.get("allergens") or [])]
    if any(not isinstance(name, str) for name in allergen_values):
        raise ValueError("Dish allergens must be strings")
    raw_names = set(allergen_values)
    aliases_used = sorted(name for name in raw_names if normalize_allergen(name) != name.strip().lower().replace(" ", "_"))
    if any(normalize_allergen(name) != normalize_allergen(normalize_allergen(name)) for name in raw_names):
        raise ValueError("Allergen normalization is not idempotent")
    normalized_count = sum(len(row.get("allergens") or []) for row in dishes)
    print(
        f"Dry run OK: {len(restaurants)} restaurants (R001..R120), "
        f"{len(dishes)} dishes (D0001..D3000), {normalized_count} allergen entries checked; "
        f"{len(aliases_used)} alias forms normalized: {', '.join(aliases_used) if aliases_used else 'none'}."
    )


def seed(connection: Any, restaurants: list[dict[str, Any]], dishes: list[dict[str, Any]]) -> None:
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
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="validate dataset contents without connecting to PostgreSQL")
    args = parser.parse_args()
    restaurants = read_json("restaurants.json")
    dishes = read_json("dishes.json")
    if args.dry_run:
        dry_run()
        return

    from dotenv import load_dotenv
    import psycopg

    load_dotenv(ROOT / "backend" / ".env")
    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        raise SystemExit("DATABASE_URL is required (set it in backend/.env or the environment).")
    with psycopg.connect(database_url) as connection:
        seed(connection, restaurants, dishes)
    print(f"Seeded {len(restaurants)} restaurants and {len(dishes)} dishes.")


if __name__ == "__main__":
    main()
