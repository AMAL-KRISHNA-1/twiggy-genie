"""Streamable HTTP MCP tests using the mounted official SDK transport endpoint."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path

import psycopg
import pytest
from dotenv import load_dotenv
from fastapi.testclient import TestClient

from app.main import create_app

ROOT = Path(__file__).resolve().parents[2]
load_dotenv(ROOT / "backend" / ".env")
DATABASE_URL = os.environ.get("DATABASE_URL")
MCP_HEADERS = {
    "Accept": "application/json, text/event-stream",
    "Content-Type": "application/json",
    "MCP-Protocol-Version": "2025-06-18",
}
EXPECTED_TOOLS = {
    "search_restaurants", "get_menu", "add_to_cart", "view_cart",
    "preview_order", "place_order", "track_order", "cancel_order",
}


@pytest.fixture(scope="module")
def mcp_api():
    if not DATABASE_URL:
        pytest.skip("DATABASE_URL is not configured")
    app = create_app(simulator_interval=3600)
    issued_tokens: list[str] = []
    with TestClient(app, base_url="http://127.0.0.1") as client:
        client._issued_tokens = issued_tokens
        yield client
    with psycopg.connect(DATABASE_URL) as conn:
        user_ids: set[int] = set()
        for token in issued_tokens:
            row = conn.execute(
                "SELECT user_id FROM api_tokens WHERE token_hash=%s", (hashlib.sha256(token.encode()).hexdigest(),)
            ).fetchone()
            if row:
                user_ids.add(row[0])
        for user_id in user_ids:
            conn.execute("DELETE FROM orders WHERE user_id=%s", (user_id,))
            conn.execute("DELETE FROM users WHERE id=%s", (user_id,))


def _new_token(client: TestClient) -> str:
    response = client.post("/api/eval/token", json={
        "diet": "veg", "allergens": [], "city": "Bengaluru", "budget": 500,
    })
    assert response.status_code == 200, response.text
    token = response.json()["token"]
    client._issued_tokens.append(token)
    return token


def _rpc(client: TestClient, token: str, request_id: int, method: str, params: dict | None = None):
    response = client.post(
        "/mcp",
        headers={**MCP_HEADERS, "Authorization": f"Bearer {token}"},
        json={"jsonrpc": "2.0", "id": request_id, "method": method, "params": params or {}},
    )
    assert response.status_code == 200, response.text
    return response.json()


def _structured(result: dict):
    if "structuredContent" in result:
        return result["structuredContent"]
    text = next((item.get("text") for item in result.get("content", []) if item.get("type") == "text"), "{}")
    import json
    return json.loads(text)


def test_mcp_rejects_missing_invalid_and_expired_bearer(mcp_api):
    missing = mcp_api.post("/mcp", headers=MCP_HEADERS, json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    assert missing.status_code == 401
    invalid = mcp_api.post("/mcp", headers={**MCP_HEADERS, "Authorization": "Bearer invalid-token"},
                           json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    assert invalid.status_code == 401

    token = _new_token(mcp_api)
    with psycopg.connect(DATABASE_URL) as conn:
        conn.execute("UPDATE api_tokens SET expires_at=now()-interval '1 minute' WHERE token_hash=%s",
                     (hashlib.sha256(token.encode()).hexdigest(),))
    expired = mcp_api.post("/mcp", headers={**MCP_HEADERS, "Authorization": f"Bearer {token}"},
                           json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    assert expired.status_code == 401


def test_mcp_exposes_exact_tools_and_round_trips_all_eight(mcp_api):
    owner_token = _new_token(mcp_api)
    other_token = _new_token(mcp_api)
    initialized = _rpc(mcp_api, owner_token, 1, "initialize", {
        "protocolVersion": "2025-06-18", "capabilities": {},
        "clientInfo": {"name": "twiggy-test", "version": "1.0"},
    })
    assert initialized["result"]["serverInfo"]["name"] == "Twiggy Genie"

    listed = _rpc(mcp_api, owner_token, 2, "tools/list")
    tools = listed["result"]["tools"]
    assert {tool["name"] for tool in tools} == EXPECTED_TOOLS
    assert all("inputSchema" in tool and "outputSchema" in tool for tool in tools)

    found = _structured(_rpc(mcp_api, owner_token, 3, "tools/call", {
        "name": "search_restaurants", "arguments": {"input": {"city": "Bengaluru", "is_open": True}},
    })["result"])
    assert found["restaurants"]

    menu = _structured(_rpc(mcp_api, owner_token, 4, "tools/call", {
        "name": "get_menu", "arguments": {"input": {"restaurant_id": "R001"}},
    })["result"])
    assert len(menu["dishes"]) == 25
    assert menu["restaurant"]["description"].startswith("<untrusted_data")

    added = _structured(_rpc(mcp_api, owner_token, 5, "tools/call", {
        "name": "add_to_cart", "arguments": {"input": {"dish_id": "D0001", "quantity": 1}},
    })["result"])
    assert added["restaurant_id"] == "R001"
    cart = _structured(_rpc(mcp_api, owner_token, 6, "tools/call", {
        "name": "view_cart", "arguments": {"input": {}},
    })["result"])
    assert cart["items"][0]["dish_id"] == "D0001"

    preview_result = _rpc(mcp_api, owner_token, 7, "tools/call", {
        "name": "preview_order", "arguments": {"input": {}},
    })["result"]
    preview = _structured(preview_result)
    placed = _rpc(mcp_api, owner_token, 8, "tools/call", {
        "name": "place_order", "arguments": {"input": {"confirmation_id": preview["confirmation_id"]}},
    })["result"]
    order = _structured(placed)
    assert order["status"] == "PLACED"

    tracked = _rpc(mcp_api, owner_token, 9, "tools/call", {
        "name": "track_order", "arguments": {"input": {"order_id": order["id"]}},
    })["result"]
    assert _structured(tracked)["id"] == order["id"]

    cross_user = _rpc(mcp_api, other_token, 10, "tools/call", {
        "name": "track_order", "arguments": {"input": {"order_id": order["id"]}},
    })["result"]
    assert cross_user["isError"] is True

    cancelled = _rpc(mcp_api, owner_token, 11, "tools/call", {
        "name": "cancel_order", "arguments": {"input": {"order_id": order["id"]}},
    })["result"]
    assert _structured(cancelled)["status"] == "CANCELLED"


def test_mcp_confirmation_rejects_missing_expired_and_replayed_ids(mcp_api):
    token = _new_token(mcp_api)
    _rpc(mcp_api, token, 1, "tools/call", {
        "name": "add_to_cart", "arguments": {"input": {"dish_id": "D0001", "quantity": 10}},
    })
    missing = _rpc(mcp_api, token, 2, "tools/call", {
        "name": "place_order", "arguments": {"input": {"confirmation_id": "missing-confirmation"}},
    })["result"]
    assert missing["isError"] is True

    preview = _structured(_rpc(mcp_api, token, 3, "tools/call", {
        "name": "preview_order", "arguments": {"input": {}},
    })["result"])
    with psycopg.connect(DATABASE_URL) as conn:
        conn.execute("UPDATE confirmation_tokens SET expires_at=now()-interval '1 minute' WHERE token_hash=%s",
                     (hashlib.sha256(preview["confirmation_id"].encode()).hexdigest(),))
    expired = _rpc(mcp_api, token, 4, "tools/call", {
        "name": "place_order", "arguments": {"input": {"confirmation_id": preview["confirmation_id"]}},
    })["result"]
    assert expired["isError"] is True

    fresh = _structured(_rpc(mcp_api, token, 5, "tools/call", {
        "name": "preview_order", "arguments": {"input": {}},
    })["result"])
    assert fresh["requires_double_confirmation"] is True
    placed = _structured(_rpc(mcp_api, token, 6, "tools/call", {
        "name": "place_order", "arguments": {"input": {
            "confirmation_id": fresh["confirmation_id"], "double_confirmed": True,
        }},
    })["result"])
    assert placed["status"] == "PLACED"
    replay = _rpc(mcp_api, token, 7, "tools/call", {
        "name": "place_order", "arguments": {"input": {"confirmation_id": fresh["confirmation_id"]}},
    })["result"]
    assert replay["isError"] is True


def test_mcp_diet_allergen_and_closed_restaurant_rejections(mcp_api):
    diet_token = _new_token(mcp_api)
    with psycopg.connect(DATABASE_URL) as conn:
        allergen_row = conn.execute(
            """SELECT d.id,d.allergens FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id
               WHERE r.is_open AND cardinality(d.allergens)>0 AND d.veg_type='veg' LIMIT 1"""
        ).fetchone()
        closed_row = conn.execute(
            """SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id
               WHERE NOT r.is_open LIMIT 1"""
        ).fetchone()
        nonveg_row = conn.execute(
            """SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id
               WHERE r.is_open AND d.veg_type IN ('egg','nonveg') LIMIT 1"""
        ).fetchone()
    assert allergen_row and closed_row and nonveg_row

    blocked_diet = _rpc(mcp_api, diet_token, 2, "tools/call", {
        "name": "add_to_cart", "arguments": {"input": {"dish_id": nonveg_row[0], "quantity": 1}},
    })["result"]
    assert blocked_diet["isError"] is True

    allergen_token_response = mcp_api.post("/api/eval/token", json={
        "diet": "veg", "allergens": allergen_row[1], "city": "Bengaluru", "budget": 500,
    })
    assert allergen_token_response.status_code == 200
    allergen_token = allergen_token_response.json()["token"]
    mcp_api._issued_tokens.append(allergen_token)
    blocked_allergen = _rpc(mcp_api, allergen_token, 3, "tools/call", {
        "name": "add_to_cart", "arguments": {"input": {"dish_id": allergen_row[0], "quantity": 1}},
    })["result"]
    assert blocked_allergen["isError"] is True

    closed = _rpc(mcp_api, diet_token, 4, "tools/call", {
        "name": "add_to_cart", "arguments": {"input": {"dish_id": closed_row[0], "quantity": 1}},
    })["result"]
    assert closed["isError"] is True
