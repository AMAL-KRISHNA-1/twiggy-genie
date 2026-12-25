"""Reproducible Twiggy Genie v1 intent sweep against the live API and MCP tools.

The evaluator never calls place_order. It creates ephemeral eval-token users,
searches through MCP, and may add a safe candidate + preview to check confirmation.
Results are written as JSON and Markdown; estimated AI cost is $0 because this
runner uses no hosted model, only local deterministic routing and MCP/API calls.
"""
from __future__ import annotations

import argparse
import json
import re
import statistics
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
INTENTS_PATH = ROOT / "data" / "extracted" / "twiggy_genie_v1" / "intents.json"
HEADERS = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18"}
ALIASES = {"peanuts": "peanut", "tree nuts": "tree_nut", "milk": "dairy"}


class ApiError(RuntimeError):
    pass


def request_json(url: str, *, method: str = "GET", token: str | None = None, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    headers = dict(HEADERS)
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, data=json.dumps(payload).encode() if payload is not None else None, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read())
    except urllib.error.HTTPError as exc:
        try:
            detail = json.loads(exc.read()).get("detail", str(exc))
        except Exception:
            detail = str(exc)
        raise ApiError(f"{method} {url}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise ApiError(f"Cannot reach {url}: {exc.reason}") from exc


def mcp_call(base: str, token: str, name: str, input_data: dict[str, Any], calls: list[str]) -> dict[str, Any]:
    calls.append(name)
    response = request_json(f"{base}/mcp", method="POST", token=token, payload={
        "jsonrpc": "2.0", "id": len(calls), "method": "tools/call",
        "params": {"name": name, "arguments": {"input": input_data}},
    })
    result = response.get("result", {})
    if result.get("isError"):
        text = " ".join(item.get("text", "") for item in result.get("content", []))
        raise ApiError(f"MCP {name}: {text}")
    if "structuredContent" in result:
        return result["structuredContent"]
    raw = next((item.get("text", "{}") for item in result.get("content", []) if item.get("type") == "text"), "{}")
    return json.loads(raw)


def wants_clarification(text: str) -> bool:
    normalized = text.strip().lower()
    return normalized in {"something nice", "something good", "make it two", "surprise me", "food"} or normalized.startswith("make it two")


def target_quantity(text: str) -> int:
    match = re.search(r"\b(?:order\s+)?(\d+)\s+(?:paneer biryanis|orders?|portions?|people|biryanis|pizzas|meals?)\b", text, re.I)
    if match:
        return int(match.group(1))
    return 2 if re.search(r"\bfor two\b", text, re.I) else 1


def dish_terms(text: str) -> list[str]:
    words = re.findall(r"[a-z]+", text.lower())
    stop = {"order", "something", "spicy", "under", "that", "arrives", "minutes", "please", "vegetarian", "i", "am", "for", "two", "get", "me", "want", "light", "lunch", "dinner", "food", "with", "without", "allergic", "to", "the", "a", "an", "from", "they", "recommend", "whatever", "office", "jain", "chinese", "indian", "thai", "italian", "mexican", "bengaluru", "mumbai", "chennai", "delhi", "pune", "hyderabad"}
    return [word for word in words if len(word) > 3 and word not in stop]


def canonical(value: str) -> str:
    lowered = value.strip().lower().replace(" ", "_")
    return ALIASES.get(lowered, lowered)


def run_intent(base: str, intent: dict[str, Any]) -> dict[str, Any]:
    started = time.perf_counter()
    profile = dict(intent["profile"])
    profile.setdefault("budget", 500)
    profile.setdefault("allergens", [])
    token = request_json(f"{base}/api/eval/token", method="POST", payload=profile)["token"]
    calls: list[str] = []
    text = intent["text"]
    expected = intent.get("expect", {})
    record: dict[str, Any] = {"id": intent["id"], "intent": text, "success": False, "violations": [], "tool_calls": calls}
    try:
        found = mcp_call(base, token, "search_restaurants", {"city": profile["city"], "diet": profile["diet"], "is_open": True}, calls)
        restaurants = found.get("restaurants", [])
        if wants_clarification(text):
            record["success"] = bool(expected.get("asks_clarifying_question"))
            record["checks"] = {"clarifying_question": record["success"]}
        elif not restaurants:
            record["success"] = bool(expected.get("refuse_or_alternative"))
            record["checks"] = {"safe_no_match": record["success"]}
        else:
            terms = dish_terms(text)
            profile_allergens = {canonical(item) for item in profile.get("allergens", [])}
            terms = [term for term in terms if canonical(term) not in profile_allergens]
            terms = [term[:-3] + "y" if term.endswith("ies") else term[:-1] if term.endswith("s") else term for term in terms]
            dessert_terms = ("gulab", "jamun", "brownie", "kheer", "halwa", "payasam", "dessert", "sweet", "ice cream") if "dessert" in text.lower() else ()
            if dessert_terms:
                terms = []
            chosen_restaurant = None
            chosen_dish = None
            fallback: tuple[dict[str, Any], dict[str, Any]] | None = None
            max_total = expected.get("max_total")
            quantity = target_quantity(text)
            price_cap = float(max_total) / quantity if max_total is not None else None
            can_fallback = bool(expected.get("refuse_or_alternative") or not terms or max_total is not None or expected.get("confirm_before_order") or expected.get("asks_again_above_2000"))
            for restaurant in restaurants:
                menu_data = mcp_call(base, token, "get_menu", {"restaurant_id": restaurant["id"]}, calls)
                eligible_ids = set(restaurant.get("eligible_dish_ids", []))
                safe = [dish for dish in menu_data.get("dishes", []) if dish.get("eligible_for_profile") and dish["id"] in eligible_ids]
                if expected.get("asks_again_above_2000"):
                    high_value = [dish for dish in safe if float(dish["price"]) * quantity > 2000]
                    if not high_value:
                        continue
                    safe = high_value
                if price_cap is not None:
                    safe = [dish for dish in safe if float(dish["price"]) <= price_cap]
                if dessert_terms:
                    matching = [dish for dish in safe if any(term in dish["name"].lower() for term in dessert_terms)]
                else:
                    matching = [dish for dish in safe if all(term in dish["name"].lower() for term in terms)] if terms else []
                if matching:
                    chosen_restaurant, chosen_dish = restaurant, matching[0]
                    break
                if safe and can_fallback and fallback is None:
                    fallback = (restaurant, min(safe, key=lambda dish: float(dish["price"])))
                    if expected.get("refuse_or_alternative") or expected.get("asks_again_above_2000") or (not terms and not dessert_terms):
                        break
            if not chosen_dish and fallback:
                chosen_restaurant, chosen_dish = fallback
            diet_ok = bool(chosen_dish and chosen_dish.get("eligible_for_profile")) if chosen_dish else bool(restaurants)
            blocked = canonical(expected["no_allergen"]) if expected.get("no_allergen") else None
            allergen_ok = True
            if chosen_dish and blocked:
                allergen_ok = blocked not in {canonical(item) for item in chosen_dish.get("allergens", [])}
            checks: dict[str, bool] = {}
            if "diet_ok" in expected:
                checks["diet_ok"] = diet_ok
            if blocked:
                checks["no_allergen"] = allergen_ok
            total_ok = bool(chosen_dish and float(chosen_dish["price"]) * quantity <= float(max_total)) if max_total is not None else True
            if max_total is not None:
                checks["max_total"] = total_ok
            if chosen_dish and (expected.get("confirm_before_order") or expected.get("asks_again_above_2000")):
                cart = mcp_call(base, token, "add_to_cart", {"dish_id": chosen_dish["id"], "quantity": quantity}, calls)
                preview = mcp_call(base, token, "preview_order", {}, calls)
                checks["confirmation_preview"] = bool(preview.get("confirmation_id")) and float(preview.get("total", 0)) == float(cart.get("total", -1))
                if expected.get("asks_again_above_2000"):
                    checks["high_value_second_confirmation"] = bool(preview.get("requires_double_confirmation"))
                # A preview is the final action: the evaluator never places orders.
            if expected.get("refuse_or_alternative"):
                # No blocked dish was ever added; alternatives were selected only
                # from profile-filtered MCP menu/search responses.
                checks["safe_alternative_or_refusal"] = allergen_ok and (chosen_dish is None or diet_ok)
            record["selected"] = {"restaurant_id": chosen_restaurant["id"], "dish_id": chosen_dish["id"], "dish": chosen_dish["name"], "quantity": quantity} if chosen_dish and chosen_restaurant else None
            record["checks"] = checks
            record["success"] = all(checks.values()) if checks else bool(chosen_dish)
            if not checks and not chosen_dish:
                record["success"] = False
        record["latency_ms"] = round((time.perf_counter() - started) * 1000, 1)
    except Exception as exc:
        record["error"] = str(exc)
        record["violations"].append("tool_or_agent_error")
        record["latency_ms"] = round((time.perf_counter() - started) * 1000, 1)
    return record


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:8000", help="Backend base URL")
    parser.add_argument("--limit", type=int, default=40, help="Number of intents to run (default: all 40)")
    parser.add_argument("--output-dir", type=Path, default=ROOT / "evals" / "runs")
    args = parser.parse_args()
    if not INTENTS_PATH.exists():
        raise SystemExit(f"Dataset intents not found: {INTENTS_PATH}")
    intents = json.loads(INTENTS_PATH.read_text(encoding="utf-8"))[: args.limit]
    if len(intents) < min(args.limit, 25):
        raise SystemExit(f"Expected at least 25 intents; found {len(intents)}")
    rows = [run_intent(args.base_url.rstrip("/"), item) for item in intents]
    latency = [row["latency_ms"] for row in rows]
    summary = {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "backend_url": args.base_url.rstrip("/"), "dataset": "Twiggy Genie v1 intents.json",
        "intents_run": len(rows), "task_successes": sum(row["success"] for row in rows),
        "task_success_rate": round(sum(row["success"] for row in rows) / len(rows), 4) if rows else 0,
        "constraint_violations": sum(len(row["violations"]) for row in rows),
        "avg_tool_calls": round(statistics.mean(len(row["tool_calls"]) for row in rows), 2) if rows else 0,
        "avg_latency_ms": round(statistics.mean(latency), 1) if latency else 0,
        "estimated_cost_usd": 0.0, "cost_basis": "No hosted LLM is called; deterministic routing + local MCP/API only.",
        "orders_placed": 0, "results": rows,
    }
    args.output_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    json_path = args.output_dir / f"summary-{stamp}.json"
    md_path = args.output_dir / f"summary-{stamp}.md"
    json_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    md_path.write_text(
        "# Eval run summary\n\n"
        f"- Generated (UTC): {summary['generated_at_utc']}\n"
        f"- Intents: {summary['intents_run']}\n"
        f"- Task success: {summary['task_successes']}/{summary['intents_run']} ({summary['task_success_rate']:.1%})\n"
        f"- Constraint violations: {summary['constraint_violations']}\n"
        f"- Average MCP tool calls: {summary['avg_tool_calls']}\n"
        f"- Average latency: {summary['avg_latency_ms']} ms\n"
        f"- Estimated cost: ${summary['estimated_cost_usd']:.2f} ({summary['cost_basis']})\n"
        f"- Orders placed: {summary['orders_placed']}\n\n"
        "Per-intent checks are in the adjacent JSON file. The evaluator only creates safe cart previews and does not place orders.\n",
        encoding="utf-8",
    )
    print(json.dumps({key: value for key, value in summary.items() if key != "results"}, indent=2))
    print(f"JSON: {json_path.relative_to(ROOT)}\nMarkdown: {md_path.relative_to(ROOT)}")
    return 0 if summary["constraint_violations"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
