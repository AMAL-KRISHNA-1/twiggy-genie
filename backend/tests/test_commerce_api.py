"""Integration tests for the Day 2 API; uses DATABASE_URL from backend/.env."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
from pathlib import Path

import psycopg
import pytest
from dotenv import load_dotenv
from fastapi.testclient import TestClient
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool

from app.main import advance_orders, create_app

ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT / "data" / "extracted" / "twiggy_genie_v1"
load_dotenv(ROOT / "backend" / ".env")
DATABASE_URL = os.environ.get("DATABASE_URL")


def _dataset():
    restaurants = json.loads((DATA_DIR / "restaurants.json").read_text(encoding="utf-8"))
    dishes = json.loads((DATA_DIR / "dishes.json").read_text(encoding="utf-8"))
    return {restaurant["id"]: restaurant for restaurant in restaurants}, dishes


def _dish(predicate):
    restaurants, dishes = _dataset()
    return next(
        dish for dish in dishes
        if restaurants[dish["restaurant_id"]]["is_open"] and predicate(dish)
    )


@pytest.fixture(scope="module")
def api():
    if not DATABASE_URL:
        pytest.skip("DATABASE_URL is not configured")
    test_app = create_app(simulator_interval=3600)
    tokens: list[str] = []
    with TestClient(test_app) as client:
        client._test_tokens = tokens
        yield client
    with psycopg.connect(DATABASE_URL) as conn:
        user_ids: set[int] = set()
        for token in tokens:
            row = conn.execute(
                "SELECT user_id FROM api_tokens WHERE token_hash=%s", (hashlib.sha256(token.encode()).hexdigest(),)
            ).fetchone()
            if row:
                user_ids.add(row[0])
        for user_id in user_ids:
            conn.execute("DELETE FROM orders WHERE user_id=%s", (user_id,))
            conn.execute("DELETE FROM users WHERE id=%s", (user_id,))


def _eval_user(client: TestClient, *, diet="veg", allergens=None):
    response = client.post("/api/eval/token", json={
        "diet": diet, "allergens": allergens or [], "city": "Bengaluru", "budget": 500,
    })
    assert response.status_code == 200, response.text
    token = response.json()["token"]
    client._test_tokens.append(token)
    return {"Authorization": f"Bearer {token}"}


def test_eval_token_profile_read_and_patch(api):
    headers = _eval_user(api, diet="jain", allergens=["tree nuts"])
    profile = api.get("/api/profile", headers=headers)
    assert profile.status_code == 200
    assert profile.json()["diet"] == "jain"
    changed = api.patch("/api/profile", headers=headers, json={"city": "Pune", "budget": 750})
    assert changed.status_code == 200
    assert changed.json()["city"] == "Pune"
    assert float(changed.json()["budget"]) == 750


def test_health_and_restaurant_filters_with_server_eta(api):
    assert api.get("/api/health").json() == {"status": "ok", "database": "ok"}
    headers = _eval_user(api)
    r001 = _dataset()[0]["R001"]
    response = api.get("/api/restaurants", headers=headers, params={
        "city": "Bengaluru", "is_open": "true", "min_rating": 4,
        "max_price": 500, "max_eta_mins": 60, "lat": r001["lat"], "lng": r001["lng"],
    })
    assert response.status_code == 200, response.text
    r001_result = next(item for item in response.json() if item["id"] == "R001")
    assert r001_result["estimated_eta_mins"] <= 60
    assert r001_result["eligible_dish_ids"]
    assert r001_result["description"].startswith('<untrusted_data source="restaurant description">')


def test_signup_and_login_issue_scoped_bearer_tokens(api):
    payload = {
        "email": f"day2-{os.urandom(6).hex()}@example.com", "password": "test-password-123",
        "diet": "veg", "allergens": [], "city": "Bengaluru", "budget": 500,
    }
    signed_up = api.post("/api/auth/signup", json=payload)
    assert signed_up.status_code == 201, signed_up.text
    api._test_tokens.append(signed_up.json()["token"])
    logged_in = api.post("/api/auth/login", json={"email": payload["email"], "password": payload["password"]})
    assert logged_in.status_code == 200, logged_in.text
    api._test_tokens.append(logged_in.json()["token"])
    assert api.get("/api/profile", headers={"Authorization": f"Bearer {logged_in.json()['token']}"}).status_code == 200


def test_cart_and_orders_are_isolated_per_user(api):
    dish = _dish(lambda row: row["id"] == "D0001")
    first = _eval_user(api)
    second = _eval_user(api)
    assert api.post("/api/cart/items", headers=first, json={"dish_id": dish["id"], "quantity": 1}).status_code == 200
    own_cart = api.get("/api/cart", headers=first).json()
    other_cart = api.get("/api/cart", headers=second).json()
    assert own_cart["items"] and own_cart["items"][0]["dish_id"] == dish["id"]
    assert other_cart["items"] == []
    assert api.get("/api/orders/999999999", headers=second).status_code == 404


def test_closed_restaurant_dishes_are_rejected(api):
    restaurants, dishes = _dataset()
    closed_restaurant = next(row for row in restaurants.values() if not row["is_open"])
    dish = next(row for row in dishes if row["restaurant_id"] == closed_restaurant["id"])
    response = api.post("/api/cart/items", headers=_eval_user(api), json={"dish_id": dish["id"], "quantity": 1})
    assert response.status_code == 409
    assert "closed" in response.json()["detail"].lower()


def test_diet_and_allergen_violations_are_blocked(api):
    forbidden_dish = _dish(lambda row: row["veg_type"] in {"egg", "nonveg"})
    response = api.post("/api/cart/items", headers=_eval_user(api, diet="veg"),
                        json={"dish_id": forbidden_dish["id"], "quantity": 1})
    assert response.status_code == 403

    allergen_dish = _dish(lambda row: row["veg_type"] == "veg" and bool(row["allergens"]))
    allergen = allergen_dish["allergens"][0]
    response = api.post("/api/cart/items", headers=_eval_user(api, allergens=[allergen]),
                        json={"dish_id": allergen_dish["id"], "quantity": 1})
    assert response.status_code == 403
    assert "allergen" in response.json()["detail"].lower()


def test_confirmation_id_required_and_single_use(api):
    headers = _eval_user(api)
    dish = _dish(lambda row: row["id"] == "D0001")
    assert api.post("/api/cart/items", headers=headers, json={"dish_id": dish["id"], "quantity": 1}).status_code == 200
    preview = api.post("/api/orders/preview", headers=headers)
    assert preview.status_code == 200
    bad = api.post("/api/orders", headers=headers, json={"confirmation_id": "not-a-real-confirmation"})
    assert bad.status_code == 400
    placed = api.post("/api/orders", headers=headers, json={"confirmation_id": preview.json()["confirmation_id"]})
    assert placed.status_code == 201, placed.text
    replay = api.post("/api/orders", headers=headers, json={"confirmation_id": preview.json()["confirmation_id"]})
    assert replay.status_code == 400


def test_high_value_order_requires_second_confirmation(api):
    headers = _eval_user(api)
    dish = _dish(lambda row: row["id"] == "D0001")
    assert api.post("/api/cart/items", headers=headers, json={"dish_id": dish["id"], "quantity": 10}).status_code == 200
    preview = api.post("/api/orders/preview", headers=headers).json()
    assert preview["requires_double_confirmation"] is True
    missing_second = api.post("/api/orders", headers=headers, json={"confirmation_id": preview["confirmation_id"]})
    assert missing_second.status_code == 400
    assert api.post("/api/orders", headers=headers,
                    json={"confirmation_id": preview["confirmation_id"], "double_confirmed": True}).status_code == 201


def test_order_lifecycle_transitions(api):
    headers = _eval_user(api)
    dish = _dish(lambda row: row["id"] == "D0001")
    api.post("/api/cart/items", headers=headers, json={"dish_id": dish["id"], "quantity": 1})
    preview = api.post("/api/orders/preview", headers=headers).json()
    placed = api.post("/api/orders", headers=headers, json={"confirmation_id": preview["confirmation_id"]})
    order_id = placed.json()["id"]
    assert placed.json()["status"] == "PLACED"

    async def tick():
        async with AsyncConnectionPool(DATABASE_URL, min_size=1, max_size=1, kwargs={"row_factory": dict_row}) as pool:
            await advance_orders(pool)

    for expected in ["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]:
        asyncio.run(tick())
        tracked = api.get(f"/api/orders/{order_id}", headers=headers)
        assert tracked.status_code == 200
        assert tracked.json()["status"] == expected
