# Twiggy Genie — Current Handoff

This note summarizes the repository foundation and Wednesday-night slice completed on Dec 22–23, 2026. The original task brief is in the user-provided `codex_project_handoff_instructions.md` (outside the repository).

## Git status

- Repository: `https://github.com/AMAL-KRISHNA-1/twiggy-genie.git`
- Branch: `main`, tracking `origin/main`
- Commit: `072d1c4` — `Set up Twiggy Genie project foundation`
- The commit was pushed successfully. The Wednesday-night slice is prepared for its own commit and push.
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

## Not implemented yet

This repository now contains the foundation plus pure guardrail helpers and a dataset dry-run. The API, eval token endpoint, authentication/token issuance, commerce logic, MCP server/tools, order lifecycle simulator, web app, and evaluation runner remain to be built according to the milestone brief. The schema has not been applied to a database and the seed loader has not been run against PostgreSQL. The schema already matches the actual restaurant and dish dataset keys, including `lat`, `lng`, `open_hours`, `price_band`, `veg_type`, `jain_friendly`, and `prep_minutes`.

Next work from the brief: implement auth and commerce API, then Streamable HTTP `/mcp` with the exact eight tools and code-level diet/allergen/order confirmation guardrails. Keep dataset descriptions untrusted, require valid unexpired preview confirmation for `place_order`, require extra confirmation over ₹2,000, and reject closed restaurants.
