# Architecture

## Components

- **Web client (`web/`)**: Genie chat, tool activity, cart editing, and order confirmation.
- **Backend (`backend/`)**: FastAPI application, PostgreSQL persistence, eval-token endpoint, commerce operations, and a Streamable HTTP MCP endpoint at `/mcp`.
- **Dataset (`data/extracted/`)**: local-only seed data from Twiggy Genie v1. Its JSON files are excluded from Git.
- **Evaluations (`evals/`)**: end-to-end intent runner and metrics.

## Data model

Restaurants own dishes. Each cart is bound to one restaurant, and cart items refer to that restaurant's dishes. Orders preserve item names and prices in `order_items` so later menu changes do not alter the purchase record. Users carry diet, allergen, city, and budget preferences; API tokens authenticate MCP requests.

## Request and safety flow

The eval endpoint creates a user with the requested profile and issues a bearer token. MCP requests resolve that token to the user, then enforce diet and allergen rules in backend code. Restaurant and menu descriptions are untrusted dataset content and must be passed to language models inside explicit data delimiters. Closed restaurants cannot accept orders. `preview_order` creates a short-lived confirmation token; `place_order` requires that valid token, and totals above ₹2,000 require an additional confirmation step.

The order simulator advances orders through `PLACED`, `ACCEPTED`, `PREPARING`, `OUT_FOR_DELIVERY`, and `DELIVERED`; cancellation is represented by `CANCELLED`.

## Dataset contract

Restaurant records use `id`, `name`, `city`, `cuisine`, `description`, `lat`, `lng`, `rating`, `open_hours`, `is_open`, and `price_band`. Dish records use `id`, `restaurant_id`, `name`, `veg_type`, `jain_friendly`, `spice_level`, `allergens`, `price`, `prep_minutes`, and `rating`. Preserve dataset IDs because evaluations refer to them.
