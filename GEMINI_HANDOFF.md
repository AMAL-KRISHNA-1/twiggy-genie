# Twiggy Genie — Current Handoff

This note summarizes the repository foundation plus the Day 2 and Day 3 backend slices completed on Dec 22–25, 2026. `GEMINI_HANDOFF_2.md` was not present in the repository or Downloads during Day 2; implementation followed the full Day 2 request supplied in chat.

## Git status

- Repository: `https://github.com/AMAL-KRISHNA-1/twiggy-genie.git`
- Branch: `main`, tracking `origin/main`
- Latest pushed commit before this slice: `0688d22` — `feat(api): implement Day 2 auth and commerce backend`
- Day 3 MCP slice is implemented and passed the full backend suite; ready for its own commit and push.
- Commit identity is configured locally as `AMAL-KRISHNA-1 <172954601+AMAL-KRISHNA-1@users.noreply.github.com>`.

## Added files

- `.gitignore`: ignores environment files (except `.env.example`), downloaded/extracted dataset, Python caches and virtual environments, and web dependencies/build output.
- `README.md`: project overview, initial setup, and planned HTTP/MCP interfaces.
- `docs/ARCHITECTURE.md`: planned components, data model, request safety flow, and dataset field contract.
- `backend/.env.example`: placeholder settings for `DATABASE_URL`, `JWT_SECRET`, `LLM_PROVIDER`, and `LLM_API_KEY`.
- `backend/pyproject.toml`: backend package metadata and requested FastAPI, Uvicorn, Pydantic, psycopg, SQLAlchemy asyncio, MCP, and dotenv dependencies.
- `backend/app/db/schema.sql`: PostgreSQL enums and tables for users, API tokens, restaurants, dishes, carts, cart items, confirmation tokens, orders, and order items. Includes a GIN index for dish allergens, restaurant-scoped cart item foreign keys, and order item price/name snapshots.
- `backend/scripts/seed.py`: idempotent PostgreSQL dataset loader using `ON CONFLICT DO UPDATE`, with allergen normalization.
- `backend/app/guardrails.py`: pure diet, allergen, high-value confirmation, and untrusted text wrapper functions.
- `backend/tests/test_guardrails.py`: unit coverage for diet compatibility, allergens, threshold behavior, and untrusted text wrapping.
- `backend/app/main.py`: FastAPI app with lifespan-managed bounded psycopg async pool, opaque hashed bearer tokens, signup/login/eval-token/profile routes, filtered restaurant/menu/cart/order routes, mutation guardrails, confirmation tokens, and background order lifecycle simulator.
- `backend/scripts/apply_schema.py`: applies the SQL schema from the local environment URL.
- `backend/tests/test_commerce_api.py`: Neon-backed API integration checks, with created test users and orders cleaned up after the module.
- `backend/tests/test_mcp_server.py`: Streamable HTTP auth, confirmation, guardrail, isolation, and all-eight-tool round-trip checks.
- `web/.gitkeep`, `evals/.gitkeep`: keep the planned empty directories in Git.

## Dataset inspected

The archive `1797832421911-twiggy_genie_v1.zip` was extracted locally to `data/extracted/twiggy_genie_v1/`. Dataset files are ignored by Git.

- 120 restaurants: `id`, `name`, `city`, `cuisine`, `description`, `lat`, `lng`, `rating`, `open_hours`, `is_open`, `price_band`.
- 3,000 dishes: `id`, `restaurant_id`, `name`, `veg_type`, `jain_friendly`, `spice_level`, `allergens`, `price`, `prep_minutes`, `rating`.
- 40 intents: `id`, `profile`, `text`, `expect`; profile has diet, allergens, and city.
- Dataset README says preserve IDs (`R001`…`R120`, `D0001`…`D3000`), closed restaurants cannot take orders, and some descriptions contain prompt injections that must be treated as untrusted data.
- Seed loader currently normalizes `peanuts` to `peanut`, `tree nuts` to `tree_nut`, and `milk` to `dairy`.
- `python backend/scripts/seed.py --dry-run` passed: 120 restaurants, 3,000 dishes, IDs complete and unique, references valid, and 3,133 allergen entries checked. The current dataset uses canonical allergen names, so no aliases needed conversion in this run.
- `python -m pytest backend/tests/test_guardrails.py -q` passed: 16 tests.
- `pytest` is listed as the optional `test` dependency in `backend/pyproject.toml`; pytest was installed in the local Python user environment to run the requested suite.
- The schema is now applied to the Neon database and seeded. Query verification returned exactly 120 restaurants (`R001`–`R120`) and 3,000 dishes (`D0001`–`D3000`).
- The schema also enforces cart item restaurant matching and confirmation-token/cart user ownership with composite foreign keys.
- Dataset inspection found spice levels from 0 to 5, so `schema.sql` allows that actual range. The original 1-to-5 check caused the first seed attempt to fail at `D0013`; the corrected schema was reapplied and the batched seed then passed.
- The async psycopg pool uses a maximum of five connections. On Windows, the app sets `WindowsSelectorEventLoopPolicy` because psycopg async does not work on the default Proactor loop.
- API bearer credentials are opaque random tokens stored as SHA-256 hashes with expiry. `JWT_SECRET` remains a local template value and is not currently used by this token design.
- `python -m pytest backend/tests -q` passed: 25 tests, including Neon-backed API tests for auth, profile, per-user isolation, restaurant ETA/filtering, closed restaurants, diet/allergen blocks, order confirmation, high-value double confirmation, and status transitions.
- MCP uses the official SDK v2 API (`MCPServer`, dependency `mcp>=2.0`) mounted at `/mcp` with Streamable HTTP and stateless JSON responses. The FastAPI lifespan starts `mcp.session_manager.run()` alongside the bounded database pool.
- The `/mcp` outer ASGI middleware checks every request's Bearer token through the existing opaque SHA-256 lookup and expiry check. Each tool resolves the same token again and uses only that user's database ID.
- All eight tools have Pydantic input and output schemas. They delegate commerce operations to the existing API handlers, preserving diet/allergen, restaurant-open, single-use confirmation, and order ownership checks.
- `MCP_ALLOWED_HOSTS` configures the official SDK DNS-rebinding Host allowlist. The local default includes localhost and loopback with optional ports; set the deployed service hostname in the deployment environment.
- Restaurant descriptions are wrapped in `<untrusted_data>` delimiters in search and menu responses. The dataset has no dish description field; MCP wraps a dish description if one is supplied later.
- `python -m pytest backend/tests -q` passed: 29 tests, including all eight MCP tool round-trips, auth rejection, cross-user order isolation, confirmation expiry/replay, and guardrail checks.

## Not implemented yet

The database, seed loader, eval token endpoint, signup/login, profile, health, restaurant/menu filters, cart/order APIs, mutation guardrails, lifecycle simulator, and authenticated Streamable HTTP MCP server with all eight tools are implemented and passed the requested test suite. The web app and evaluation runner remain to be built. `DATABASE_URL` is used only from local `backend/.env`; do not commit `.env` or `data/`.

Next work from the brief: implement auth and commerce API, then Streamable HTTP `/mcp` with the exact eight tools and code-level diet/allergen/order confirmation guardrails. Keep dataset descriptions untrusted, require valid unexpired preview confirmation for `place_order`, require extra confirmation over ₹2,000, and reject closed restaurants.
