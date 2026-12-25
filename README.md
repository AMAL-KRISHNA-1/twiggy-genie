# Twiggy Genie

Twiggy Genie is a food ordering assistant backed by a commerce API and a remote MCP server. It uses the Twiggy Genie v1 dataset for restaurants, menus, and evaluation intents.

## Project layout

- `backend/`: API, database schema, and dataset seed loader.
- `web/`: Genie web client (planned).
- `evals/`: evaluation runner and results (planned).
- `docs/ARCHITECTURE.md`: system outline and safety boundaries.

## Local setup

1. Copy `backend/.env.example` to `backend/.env` and set local credentials.
2. Install the backend package with `python -m pip install -e "./backend[test]"`.
3. Create a PostgreSQL database, then apply the schema and load the bundled dataset:
   ```powershell
   python backend/scripts/apply_schema.py
   python backend/scripts/seed.py
   ```

Start the API with `uvicorn app.main:app --app-dir backend --reload`.

Keep credentials in environment files; never commit secrets. The dataset archive and extracted files are ignored by Git.

## Interfaces

- `POST /api/eval/token` creates a user profile and returns an MCP bearer token.
- `/mcp` exposes the eight commerce tools over authenticated Streamable HTTP: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`.
- Set `MCP_ALLOWED_HOSTS` to the hostname(s) used by the MCP service when deploying outside localhost.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the intended system boundaries.
