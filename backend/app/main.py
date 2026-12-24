"""Twiggy Genie Day 2 API: authentication, profiles, commerce, and orders."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import math
import os
import secrets
from contextlib import asynccontextmanager, suppress
from decimal import Decimal
from pathlib import Path
from typing import Any, Literal

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException, Query, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, ConfigDict, EmailStr, Field, model_validator
from psycopg import AsyncConnection
from psycopg.errors import UniqueViolation
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool

from app.guardrails import (
    contains_user_allergen,
    is_diet_compatible,
    requires_high_value_confirmation,
    wrap_untrusted_text,
)

if os.name == "nt":
    # psycopg's async libpq integration requires the selector loop on Windows.
    asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())

ROOT = Path(__file__).resolve().parents[1]
load_dotenv(ROOT / ".env")
DIETS = Literal["veg", "jain", "eggetarian", "nonveg"]
ORDER_STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]
bearer = HTTPBearer(auto_error=False)


class ProfileFields(BaseModel):
    diet: DIETS
    allergens: list[str] = Field(default_factory=list)
    city: str = Field(min_length=1, max_length=100)
    budget: Decimal = Field(ge=0, max_digits=10, decimal_places=2)
    lat: float | None = Field(default=None, ge=-90, le=90)
    lng: float | None = Field(default=None, ge=-180, le=180)

    @model_validator(mode="after")
    def coordinates_pair(self):
        if (self.lat is None) != (self.lng is None):
            raise ValueError("lat and lng must be supplied together")
        return self


class EvalTokenBody(ProfileFields):
    pass


class SignupBody(ProfileFields):
    email: EmailStr
    password: str = Field(min_length=8, max_length=256)


class LoginBody(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=256)


class ProfilePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    diet: DIETS | None = None
    allergens: list[str] | None = None
    city: str | None = Field(default=None, min_length=1, max_length=100)
    budget: Decimal | None = Field(default=None, ge=0, max_digits=10, decimal_places=2)
    lat: float | None = Field(default=None, ge=-90, le=90)
    lng: float | None = Field(default=None, ge=-180, le=180)

    @model_validator(mode="after")
    def coordinates_pair(self):
        if "lat" in self.model_fields_set and "lng" not in self.model_fields_set:
            raise ValueError("lat and lng must be patched together")
        if "lng" in self.model_fields_set and "lat" not in self.model_fields_set:
            raise ValueError("lat and lng must be patched together")
        return self


class CartItemBody(BaseModel):
    dish_id: str = Field(min_length=1, max_length=20)
    quantity: int = Field(default=1, ge=1, le=99)


class QuantityBody(BaseModel):
    quantity: int = Field(ge=1, le=99)


class PlaceOrderBody(BaseModel):
    confirmation_id: str = Field(min_length=1)
    double_confirmed: bool = False


def _password_hash(password: str, salt: bytes | None = None, rounds: int = 310_000) -> str:
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, rounds)
    return "pbkdf2_sha256${}${}${}".format(
        rounds,
        base64.urlsafe_b64encode(salt).decode(),
        base64.urlsafe_b64encode(digest).decode(),
    )


def _password_matches(password: str, encoded: str) -> bool:
    try:
        scheme, rounds, salt_text, expected = encoded.split("$", 3)
        if scheme != "pbkdf2_sha256":
            return False
        actual = _password_hash(password, base64.urlsafe_b64decode(salt_text), int(rounds)).split("$", 3)[3]
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError):
        return False


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _issue_token() -> str:
    return secrets.token_urlsafe(32)


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    radius_km = 6371.0
    lat1r, lat2r = math.radians(lat1), math.radians(lat2)
    dlat, dlng = math.radians(lat2 - lat1), math.radians(lng2 - lng1)
    a = math.sin(dlat / 2) ** 2 + math.cos(lat1r) * math.cos(lat2r) * math.sin(dlng / 2) ** 2
    return 2 * radius_km * math.asin(math.sqrt(a))


def delivery_eta(prep_minutes: int, restaurant_lat: float, restaurant_lng: float, user_lat: float, user_lng: float) -> int:
    travel_minutes = math.ceil(haversine_km(restaurant_lat, restaurant_lng, user_lat, user_lng) / 25 * 60)
    return prep_minutes + travel_minutes


async def advance_orders(pool: AsyncConnectionPool) -> None:
    async with pool.connection() as conn:
        await conn.execute(
            """UPDATE orders SET status = CASE status
                 WHEN 'PLACED' THEN 'ACCEPTED'::order_status_type
                 WHEN 'ACCEPTED' THEN 'PREPARING'::order_status_type
                 WHEN 'PREPARING' THEN 'OUT_FOR_DELIVERY'::order_status_type
                 WHEN 'OUT_FOR_DELIVERY' THEN 'DELIVERED'::order_status_type
                 ELSE status END,
               updated_at = now()
               WHERE status IN ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY')"""
        )
        await conn.commit()


async def _order_simulator(pool: AsyncConnectionPool, interval: float) -> None:
    while True:
        await asyncio.sleep(interval)
        await advance_orders(pool)


def create_app(database_url: str | None = None, simulator_interval: float | None = None) -> FastAPI:
    db_url = database_url or os.environ.get("DATABASE_URL")
    interval = simulator_interval or float(os.environ.get("ORDER_SIMULATOR_INTERVAL_SECONDS", "30"))
    if interval <= 0:
        raise ValueError("ORDER_SIMULATOR_INTERVAL_SECONDS must be positive")

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if not db_url:
            raise RuntimeError("DATABASE_URL is required; set it in backend/.env")
        pool = AsyncConnectionPool(
            conninfo=db_url,
            min_size=1,
            max_size=5,
            timeout=10,
            kwargs={"row_factory": dict_row},
            open=False,
        )
        await pool.open()
        await pool.wait(timeout=10)
        app.state.pool = pool
        task = asyncio.create_task(_order_simulator(pool, interval))
        app.state.order_simulator_task = task
        try:
            yield
        finally:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task
            await pool.close()

    app = FastAPI(title="Twiggy Genie API", version="0.2.0", lifespan=lifespan)

    async def current_user(
        request: Request,
        credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
    ) -> dict[str, Any]:
        if not credentials or credentials.scheme.lower() != "bearer":
            raise HTTPException(status_code=401, detail="Bearer token required", headers={"WWW-Authenticate": "Bearer"})
        async with request.app.state.pool.connection() as conn:
            row = await (await conn.execute(
                """SELECT u.id,u.email,u.diet,u.allergens,u.city,u.budget,u.lat,u.lng
                   FROM api_tokens t JOIN users u ON u.id=t.user_id
                   WHERE t.token_hash=%s AND t.expires_at > now()""",
                (_hash_token(credentials.credentials),),
            )).fetchone()
        if not row:
            raise HTTPException(status_code=401, detail="Invalid or expired bearer token", headers={"WWW-Authenticate": "Bearer"})
        return row

    async def create_user_token(conn: AsyncConnection, user_id: int) -> str:
        token = _issue_token()
        await conn.execute(
            "INSERT INTO api_tokens (user_id,token_hash,expires_at) VALUES (%s,%s,now()+interval '30 days')",
            (user_id, _hash_token(token)),
        )
        return token

    async def get_cart_data(conn: AsyncConnection, user_id: int) -> dict[str, Any] | None:
        cart = await (await conn.execute(
            "SELECT id,restaurant_id,updated_at FROM carts WHERE user_id=%s", (user_id,)
        )).fetchone()
        if not cart:
            return None
        rows = await (await conn.execute(
            """SELECT ci.dish_id,ci.quantity,d.name,d.price,d.allergens,d.veg_type,d.jain_friendly,r.name AS restaurant_name,r.is_open
               FROM cart_items ci JOIN dishes d ON d.id=ci.dish_id
               JOIN restaurants r ON r.id=d.restaurant_id WHERE ci.cart_id=%s ORDER BY d.id""",
            (cart["id"],),
        )).fetchall()
        items = [
            {"dish_id": row["dish_id"], "name": row["name"], "quantity": row["quantity"],
             "unit_price": row["price"], "line_total": row["price"] * row["quantity"]}
            for row in rows
        ]
        total = sum((item["line_total"] for item in items), Decimal("0"))
        return {"id": cart["id"], "restaurant_id": cart["restaurant_id"],
                "restaurant_name": rows[0]["restaurant_name"] if rows else None,
                "is_open": rows[0]["is_open"] if rows else None,
                "items": items, "total": total}

    async def invalidate_confirmations(conn: AsyncConnection, cart_id: int) -> None:
        await conn.execute(
            "DELETE FROM confirmation_tokens WHERE cart_id=%s AND confirmed_at IS NULL", (cart_id,)
        )

    @app.get("/api/health")
    async def health(request: Request):
        try:
            async with request.app.state.pool.connection() as conn:
                await conn.execute("SELECT 1")
            return {"status": "ok", "database": "ok"}
        except Exception as exc:
            raise HTTPException(status_code=503, detail="Database unavailable") from exc

    @app.post("/api/eval/token")
    async def eval_token(body: EvalTokenBody, request: Request):
        async with request.app.state.pool.connection() as conn:
            async with conn.transaction():
                row = await (await conn.execute(
                    """INSERT INTO users (diet,allergens,city,budget,lat,lng)
                       VALUES (%s,%s,%s,%s,%s,%s) RETURNING id""",
                    (body.diet, body.allergens, body.city, body.budget, body.lat, body.lng),
                )).fetchone()
                token = await create_user_token(conn, row["id"])
        return {"token": token}

    @app.post("/api/auth/signup", status_code=201)
    async def signup(body: SignupBody, request: Request):
        async with request.app.state.pool.connection() as conn:
            try:
                async with conn.transaction():
                    row = await (await conn.execute(
                        """INSERT INTO users (email,password_hash,diet,allergens,city,budget,lat,lng)
                           VALUES (%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
                        (str(body.email).lower(), _password_hash(body.password), body.diet, body.allergens,
                         body.city, body.budget, body.lat, body.lng),
                    )).fetchone()
                    token = await create_user_token(conn, row["id"])
            except UniqueViolation as exc:
                raise HTTPException(status_code=409, detail="Email already registered") from exc
        return {"token": token}

    @app.post("/api/auth/login")
    async def login(body: LoginBody, request: Request):
        async with request.app.state.pool.connection() as conn:
            row = await (await conn.execute(
                "SELECT id,password_hash FROM users WHERE email=%s", (str(body.email).lower(),)
            )).fetchone()
            if not row or not row["password_hash"] or not _password_matches(body.password, row["password_hash"]):
                raise HTTPException(status_code=401, detail="Invalid email or password")
            async with conn.transaction():
                token = await create_user_token(conn, row["id"])
        return {"token": token}

    @app.get("/api/profile")
    async def get_profile(user: dict[str, Any] = Depends(current_user)):
        return {key: user[key] for key in ("email", "diet", "allergens", "city", "budget", "lat", "lng")}

    @app.patch("/api/profile")
    async def patch_profile(body: ProfilePatch, request: Request, user: dict[str, Any] = Depends(current_user)):
        changes = body.model_dump(exclude_unset=True)
        if not changes:
            return {key: user[key] for key in ("email", "diet", "allergens", "city", "budget", "lat", "lng")}
        assignments = ",".join(f"{column}=%s" for column in changes)
        async with request.app.state.pool.connection() as conn:
            async with conn.transaction():
                await conn.execute(f"UPDATE users SET {assignments} WHERE id=%s", (*changes.values(), user["id"]))
                await conn.execute("DELETE FROM confirmation_tokens WHERE user_id=%s AND confirmed_at IS NULL", (user["id"],))
                row = await (await conn.execute(
                    "SELECT email,diet,allergens,city,budget,lat,lng FROM users WHERE id=%s", (user["id"],)
                )).fetchone()
        return row

    @app.get("/api/restaurants")
    async def restaurants(
        request: Request,
        city: str | None = None,
        cuisine: str | None = None,
        diet: DIETS | None = None,
        max_price: Decimal | None = Query(default=None, ge=0),
        min_rating: float | None = Query(default=None, ge=0, le=5),
        max_eta_mins: int | None = Query(default=None, ge=0),
        is_open: bool | None = None,
        lat: float | None = Query(default=None, ge=-90, le=90),
        lng: float | None = Query(default=None, ge=-180, le=180),
        user: dict[str, Any] = Depends(current_user),
    ):
        if (lat is None) != (lng is None):
            raise HTTPException(status_code=422, detail="lat and lng must be supplied together")
        user_lat, user_lng = (lat, lng) if lat is not None else (user["lat"], user["lng"])
        if max_eta_mins is not None and (user_lat is None or user_lng is None):
            raise HTTPException(status_code=422, detail="Set profile lat/lng or provide lat/lng query parameters for ETA filtering")
        clauses, params = [], []
        for column, value in (("r.city", city or user["city"]), ("r.cuisine", cuisine)):
            if value is not None:
                clauses.append(f"{column} ILIKE %s")
                params.append(f"%{value}%" if column == "r.cuisine" else value)
        if min_rating is not None:
            clauses.append("r.rating >= %s")
            params.append(min_rating)
        if is_open is not None:
            clauses.append("r.is_open=%s")
            params.append(is_open)
        where = " WHERE " + " AND ".join(clauses) if clauses else ""
        async with request.app.state.pool.connection() as conn:
            rows = await (await conn.execute(
                "SELECT r.id,r.name,r.city,r.cuisine,r.description,r.lat,r.lng,r.rating,r.open_hours,r.is_open,r.price_band,"
                "d.id AS dish_id,d.veg_type,d.jain_friendly,d.allergens,d.price,d.prep_minutes "
                "FROM restaurants r LEFT JOIN dishes d ON d.restaurant_id=r.id" + where + " ORDER BY r.id,d.id",
                params,
            )).fetchall()
        grouped: dict[str, dict[str, Any]] = {}
        for row in rows:
            restaurant = grouped.setdefault(row["id"], {key: row[key] for key in (
                "id", "name", "city", "cuisine", "description", "lat", "lng", "rating", "open_hours", "is_open", "price_band")})
            if row["dish_id"] is None:
                continue
            if max_price is not None and row["price"] > max_price:
                continue
            if not is_diet_compatible(user["diet"], row["veg_type"], row["jain_friendly"]):
                continue
            if diet and not is_diet_compatible(diet, row["veg_type"], row["jain_friendly"]):
                continue
            if contains_user_allergen(user["allergens"], row["allergens"] or []):
                continue
            eta = delivery_eta(row["prep_minutes"], row["lat"] if "lat" in row else restaurant["lat"],
                               restaurant["lng"], user_lat, user_lng) if user_lat is not None else row["prep_minutes"]
            if max_eta_mins is None or eta <= max_eta_mins:
                restaurant.setdefault("eligible_dish_ids", []).append(row["dish_id"])
                restaurant["estimated_eta_mins"] = min(restaurant.get("estimated_eta_mins", eta), eta)
        result = [item for item in grouped.values() if item.get("eligible_dish_ids")]
        for item in result:
            item["description"] = wrap_untrusted_text(item["description"], "restaurant description")
        return result

    @app.get("/api/restaurants/{restaurant_id}/menu")
    async def menu(restaurant_id: str, request: Request, user: dict[str, Any] = Depends(current_user)):
        async with request.app.state.pool.connection() as conn:
            restaurant = await (await conn.execute(
                "SELECT id,name,city,is_open,description FROM restaurants WHERE id=%s", (restaurant_id,)
            )).fetchone()
            if not restaurant:
                raise HTTPException(status_code=404, detail="Restaurant not found")
            dishes = await (await conn.execute(
                "SELECT id,name,veg_type,jain_friendly,spice_level,allergens,price,prep_minutes,rating FROM dishes WHERE restaurant_id=%s ORDER BY id",
                (restaurant_id,),
            )).fetchall()
        restaurant["description"] = wrap_untrusted_text(restaurant["description"], "restaurant description")
        return {"restaurant": restaurant, "dishes": [
            {**dish, "eligible_for_profile": is_diet_compatible(user["diet"], dish["veg_type"], dish["jain_friendly"])
             and not contains_user_allergen(user["allergens"], dish["allergens"] or [])}
            for dish in dishes
        ]}

    @app.get("/api/cart")
    async def get_cart(request: Request, user: dict[str, Any] = Depends(current_user)):
        async with request.app.state.pool.connection() as conn:
            return await get_cart_data(conn, user["id"]) or {"restaurant_id": None, "items": [], "total": Decimal("0")}

    @app.post("/api/cart/items")
    async def add_cart_item(body: CartItemBody, request: Request, user: dict[str, Any] = Depends(current_user)):
        async with request.app.state.pool.connection() as conn:
            async with conn.transaction():
                dish = await (await conn.execute(
                    """SELECT d.id,d.restaurant_id,d.veg_type,d.jain_friendly,d.allergens,r.is_open
                       FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE d.id=%s""", (body.dish_id,)
                )).fetchone()
                if not dish:
                    raise HTTPException(status_code=404, detail="Dish not found")
                if not dish["is_open"]:
                    raise HTTPException(status_code=409, detail="Restaurant is closed")
                if not is_diet_compatible(user["diet"], dish["veg_type"], dish["jain_friendly"]):
                    raise HTTPException(status_code=403, detail="Dish violates your diet profile")
                if contains_user_allergen(user["allergens"], dish["allergens"] or []):
                    raise HTTPException(status_code=403, detail="Dish contains an allergen from your profile")
                cart = await (await conn.execute("SELECT id,restaurant_id FROM carts WHERE user_id=%s FOR UPDATE", (user["id"],))).fetchone()
                if cart and cart["restaurant_id"] != dish["restaurant_id"]:
                    item = await (await conn.execute("SELECT 1 FROM cart_items WHERE cart_id=%s LIMIT 1", (cart["id"],))).fetchone()
                    if item:
                        raise HTTPException(status_code=409, detail="A cart can contain dishes from one restaurant only")
                    await conn.execute("UPDATE carts SET restaurant_id=%s,updated_at=now() WHERE id=%s", (dish["restaurant_id"], cart["id"]))
                if not cart:
                    cart = await (await conn.execute(
                        "INSERT INTO carts (user_id,restaurant_id) VALUES (%s,%s) RETURNING id,restaurant_id",
                        (user["id"], dish["restaurant_id"]),
                    )).fetchone()
                await conn.execute(
                    """INSERT INTO cart_items (cart_id,restaurant_id,dish_id,quantity) VALUES (%s,%s,%s,%s)
                       ON CONFLICT (cart_id,dish_id) DO UPDATE SET quantity=cart_items.quantity+EXCLUDED.quantity""",
                    (cart["id"], dish["restaurant_id"], dish["id"], body.quantity),
                )
                await invalidate_confirmations(conn, cart["id"])
                await conn.execute("UPDATE carts SET updated_at=now() WHERE id=%s", (cart["id"],))
                result = await get_cart_data(conn, user["id"])
        return result

    @app.patch("/api/cart/items/{dish_id}")
    async def update_cart_item(dish_id: str, body: QuantityBody, request: Request, user: dict[str, Any] = Depends(current_user)):
        async with request.app.state.pool.connection() as conn:
            async with conn.transaction():
                cart = await (await conn.execute("SELECT id FROM carts WHERE user_id=%s FOR UPDATE", (user["id"],))).fetchone()
                if not cart:
                    raise HTTPException(status_code=404, detail="Cart item not found")
                item = await (await conn.execute(
                    "SELECT ci.dish_id,d.veg_type,d.jain_friendly,d.allergens,r.is_open FROM cart_items ci JOIN dishes d ON d.id=ci.dish_id JOIN restaurants r ON r.id=d.restaurant_id WHERE ci.cart_id=%s AND ci.dish_id=%s",
                    (cart["id"], dish_id),
                )).fetchone()
                if not item:
                    raise HTTPException(status_code=404, detail="Cart item not found")
                if not item["is_open"]:
                    raise HTTPException(status_code=409, detail="Restaurant is closed")
                if not is_diet_compatible(user["diet"], item["veg_type"], item["jain_friendly"]) or contains_user_allergen(user["allergens"], item["allergens"] or []):
                    raise HTTPException(status_code=403, detail="Dish no longer satisfies your profile")
                await conn.execute("UPDATE cart_items SET quantity=%s WHERE cart_id=%s AND dish_id=%s", (body.quantity, cart["id"], dish_id))
                await invalidate_confirmations(conn, cart["id"])
                await conn.execute("UPDATE carts SET updated_at=now() WHERE id=%s", (cart["id"],))
                result = await get_cart_data(conn, user["id"])
        return result

    @app.delete("/api/cart/{dish_id}")
    async def delete_cart_item(dish_id: str, request: Request, user: dict[str, Any] = Depends(current_user)):
        async with request.app.state.pool.connection() as conn:
            async with conn.transaction():
                cart = await (await conn.execute("SELECT id FROM carts WHERE user_id=%s FOR UPDATE", (user["id"],))).fetchone()
                if not cart:
                    raise HTTPException(status_code=404, detail="Cart item not found")
                result = await conn.execute("DELETE FROM cart_items WHERE cart_id=%s AND dish_id=%s", (cart["id"], dish_id))
                if result.rowcount == 0:
                    raise HTTPException(status_code=404, detail="Cart item not found")
                await invalidate_confirmations(conn, cart["id"])
                result_data = await get_cart_data(conn, user["id"])
        return result_data

    @app.post("/api/orders/preview")
    async def preview_order(request: Request, user: dict[str, Any] = Depends(current_user)):
        async with request.app.state.pool.connection() as conn:
            async with conn.transaction():
                cart = await get_cart_data(conn, user["id"])
                if not cart or not cart["items"]:
                    raise HTTPException(status_code=400, detail="Cart is empty")
                if not cart["is_open"]:
                    raise HTTPException(status_code=409, detail="Restaurant is closed")
                for item in cart["items"]:
                    row = await (await conn.execute(
                        "SELECT d.veg_type,d.jain_friendly,d.allergens FROM dishes d WHERE d.id=%s", (item["dish_id"],)
                    )).fetchone()
                    if not is_diet_compatible(user["diet"], row["veg_type"], row["jain_friendly"]) or contains_user_allergen(user["allergens"], row["allergens"] or []):
                        raise HTTPException(status_code=403, detail="Cart contains a dish that violates your profile")
                raw_confirmation = _issue_token()
                high_value = requires_high_value_confirmation(cart["total"])
                await conn.execute(
                    """INSERT INTO confirmation_tokens (user_id,cart_id,token_hash,total,requires_double_confirmation,expires_at)
                       VALUES (%s,%s,%s,%s,%s,now()+interval '5 minutes')""",
                    (user["id"], cart["id"], _hash_token(raw_confirmation), cart["total"], high_value),
                )
        return {"confirmation_id": raw_confirmation, "total": cart["total"], "requires_double_confirmation": high_value,
                "expires_in_seconds": 300, "items": cart["items"]}

    @app.post("/api/orders", status_code=201)
    async def place_order(body: PlaceOrderBody, request: Request, user: dict[str, Any] = Depends(current_user)):
        async with request.app.state.pool.connection() as conn:
            async with conn.transaction():
                confirmation = await (await conn.execute(
                    """SELECT id,cart_id,total,requires_double_confirmation FROM confirmation_tokens
                       WHERE user_id=%s AND token_hash=%s AND confirmed_at IS NULL AND expires_at>now() FOR UPDATE""",
                    (user["id"], _hash_token(body.confirmation_id)),
                )).fetchone()
                if not confirmation:
                    raise HTTPException(status_code=400, detail="Valid, unused confirmation_id required")
                if confirmation["requires_double_confirmation"] and not body.double_confirmed:
                    raise HTTPException(status_code=400, detail="Order total exceeds ₹2,000; double confirmation required")
                cart = await get_cart_data(conn, user["id"])
                if not cart or cart["id"] != confirmation["cart_id"] or not cart["items"]:
                    raise HTTPException(status_code=409, detail="Cart changed after preview")
                if cart["total"] != confirmation["total"]:
                    raise HTTPException(status_code=409, detail="Cart total changed after preview")
                if not cart["is_open"]:
                    raise HTTPException(status_code=409, detail="Restaurant is closed")
                async with conn.cursor() as cursor:
                    await cursor.execute(
                        """SELECT d.id,d.veg_type,d.jain_friendly,d.allergens FROM cart_items ci
                           JOIN dishes d ON d.id=ci.dish_id WHERE ci.cart_id=%s""",
                        (cart["id"],),
                    )
                    order_dishes = await cursor.fetchall()
                for dish in order_dishes:
                    if not is_diet_compatible(user["diet"], dish["veg_type"], dish["jain_friendly"]):
                        raise HTTPException(status_code=403, detail="Cart contains a dish that violates your diet profile")
                    if contains_user_allergen(user["allergens"], dish["allergens"] or []):
                        raise HTTPException(status_code=403, detail="Cart contains a dish with an allergen from your profile")
                order = await (await conn.execute(
                    "INSERT INTO orders (user_id,restaurant_id,status,total) VALUES (%s,%s,'PLACED',%s) RETURNING id,status,total,created_at",
                    (user["id"], cart["restaurant_id"], cart["total"]),
                )).fetchone()
                for item in cart["items"]:
                    await conn.execute(
                        "INSERT INTO order_items (order_id,dish_id,dish_name,quantity,unit_price,line_total) VALUES (%s,%s,%s,%s,%s,%s)",
                        (order["id"], item["dish_id"], item["name"], item["quantity"], item["unit_price"], item["line_total"]),
                    )
                await conn.execute("UPDATE confirmation_tokens SET confirmed_at=now() WHERE id=%s", (confirmation["id"],))
                await conn.execute("DELETE FROM cart_items WHERE cart_id=%s", (cart["id"],))
        return order

    @app.get("/api/orders/{order_id}")
    async def track_order(order_id: int, request: Request, user: dict[str, Any] = Depends(current_user)):
        async with request.app.state.pool.connection() as conn:
            order = await (await conn.execute(
                "SELECT id,restaurant_id,status,total,created_at,updated_at FROM orders WHERE id=%s AND user_id=%s",
                (order_id, user["id"]),
            )).fetchone()
            if not order:
                raise HTTPException(status_code=404, detail="Order not found")
            items = await (await conn.execute(
                "SELECT dish_id,dish_name,quantity,unit_price,line_total FROM order_items WHERE order_id=%s ORDER BY id",
                (order_id,),
            )).fetchall()
        return {**order, "items": items}

    @app.post("/api/orders/{order_id}/cancel")
    async def cancel_order(order_id: int, request: Request, user: dict[str, Any] = Depends(current_user)):
        async with request.app.state.pool.connection() as conn:
            async with conn.transaction():
                order = await (await conn.execute(
                    "SELECT id,status FROM orders WHERE id=%s AND user_id=%s FOR UPDATE", (order_id, user["id"])
                )).fetchone()
                if not order:
                    raise HTTPException(status_code=404, detail="Order not found")
                if order["status"] in ("DELIVERED", "CANCELLED"):
                    raise HTTPException(status_code=409, detail=f"Cannot cancel order in {order['status']} status")
                row = await (await conn.execute(
                    "UPDATE orders SET status='CANCELLED',updated_at=now() WHERE id=%s RETURNING id,status,total,updated_at",
                    (order_id,),
                )).fetchone()
        return row

    return app


app = create_app()
