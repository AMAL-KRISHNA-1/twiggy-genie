# Twiggy Genie

Twiggy Genie is a profile-aware food ordering assistant. The Next.js app streams a readable activity trace, uses authenticated MCP tools for restaurant and cart work, and asks for an explicit `yes` before placing an order. Diet and allergen rules, open status, totals, confirmation expiry, and user ownership are enforced by the FastAPI backend.

## Project layout

- `backend/`: FastAPI, PostgreSQL schema/seed loader, HTTP commerce API, and Streamable HTTP MCP server.
- `web/`: Next.js 16, React 19, and Tailwind split-pane chat/cart interface.
- `evals/`: reproducible intent sweep and generated run summaries.
- `docs/ARCHITECTURE.md`: component flow, data model, and safety boundaries.
- `data/extracted/`: local Twiggy Genie v1 data; ignored by Git.

## Local setup

1. Copy `backend/.env.example` to `backend/.env` and set `DATABASE_URL`, `JWT_SECRET`, and `MCP_ALLOWED_HOSTS`. Never commit `backend/.env` or dataset files.
2. Install and prepare the backend:
   ```powershell
   python -m pip install -e "./backend[test]"
   python backend/scripts/apply_schema.py
   python backend/scripts/seed.py
   ```
3. Start the API from the repository root:
   ```powershell
   python backend/scripts/run_dev.py
   ```
4. In a second terminal, install and start the web app:
   ```powershell
   cd web
   npm install
   Copy-Item .env.example .env.local
   npm run dev
   ```
   The web server uses `BACKEND_URL=http://127.0.0.1:8000` by default. Open `http://localhost:3000`.

## Live deployment and verification

- Frontend: [twiggy-genie-zeta-henna.vercel.app](https://twiggy-genie-zeta-henna.vercel.app)
- Backend and MCP: [twiggy-genie-xv14.onrender.com](https://twiggy-genie-xv14.onrender.com)
- Set the Render service's `MCP_ALLOWED_HOSTS` to include `twiggy-genie-xv14.onrender.com`; otherwise MCP requests can be rejected by the SDK host check.
- The backend currently uses Render's Free compute. It spins down after 15 minutes without inbound traffic; the first request wakes it and can take 50 seconds or more. Login retries server failures for about 72 seconds, so let the retry finish before restarting the service. If it still fails, inspect Render logs and confirm Render's `DATABASE_URL` points to the current Neon endpoint. A paid instance is required for guaranteed always-on compute. Keeping a Free instance warm with external pings uses nearly all of Render's 750 monthly free instance hours for one service.
- Server routes use `BACKEND_URL` when configured. In a Vercel runtime with no override, they default to the Render backend above; local development defaults to `http://127.0.0.1:8000`.
- Incognito end-to-end verification: Order **#33** was placed after preview confirmation and polled to **ACCEPTED**; the run showed **21 MCP calls**.

## Sign in and use

- **Quick eval session:** choose diet, city, budget, and comma-separated allergens on the landing screen. This calls `POST /api/eval/token` and is the simplest local test login.
- **Account:** create an account with email/password, or log in with an existing account. Signup needs at least eight password characters.
- Ask for a dish or restaurant, then refine the result in another turn. `make it two` updates a single cart line; a swap request finds a lower-spice eligible option on the current restaurant menu. Genie asks a clarifying question if there is no clear target.
- Say `change my city to Bengaluru` or `change my diet to nonveg` to update saved preferences in chat. Restaurant listings currently cover Bengaluru, Chennai, Delhi, Hyderabad, Mumbai, and Pune; other profile cities return an explanation instead of an empty generic result.
- Adding a dish from the same restaurant keeps existing cart items and adds the selected dish. A different restaurant is rejected to preserve the one-restaurant cart; the app names the rejected dish and clears the old preview.
- A cart preview is always shown before placing an order. Reply `yes` (or use the preview button). A total above ₹2,000 requires another `yes`. The backend confirmation is single-use and expires after five minutes.
- Track or cancel by order number, for example `track order #123`.

## API and MCP

- `POST /api/eval/token`, signup/login, `/api/profile`, restaurants, cart, and orders are authenticated as appropriate.
- `/mcp` exposes `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order` over Streamable HTTP.
- The Next.js route at `/api/chat` proxies MCP calls and streams trace/message events to the browser. `BACKEND_URL` stays server-side.
- Set `MCP_ALLOWED_HOSTS` to backend service hostnames in deployments. Local defaults allow localhost and loopback with optional ports.

## Checks and evaluations

Run backend checks from the root:

```powershell
python -m pytest backend/tests -q
```

Run a 40-intent live sweep with the API running:

```powershell
python evals/run_eval.py --base-url http://127.0.0.1:8000 --limit 40
```

It loads `data/extracted/twiggy_genie_v1/intents.json`, creates one profile token per intent, and exercises search/menu/cart/preview via MCP. It never calls `place_order`, so no evaluation order is sent. It saves timestamped JSON and Markdown under ignored `evals/runs/`. The success rate is based on each intent's stated expected checks; constraint violations count tool/agent errors. Average MCP calls and wall-clock latency are reported. Estimated AI cost is $0 because this implementation uses deterministic routing and no hosted model. This is a reproducible integration sweep, not an LLM quality benchmark.

Sample full run (2026-12-25): 39/40 task checks passed (97.5%), 0 tool/guardrail violations, 5.8 average MCP calls, 7,001.5 ms average intent latency, $0 estimated model cost, and 0 orders placed. The remaining case requested dessert under ₹150 while avoiding tree nuts in Hyderabad; no dish in the dataset satisfies both constraints, so the evaluator reports no task match instead of selecting an unsafe or over-budget dish.

### Feature status

- **M1/M2:** backend auth, profile, restaurant/menu, cart/order APIs and per-user scoping implemented.
- **M3/M5:** authenticated MCP server and backend guardrails implemented.
- **M4/G1:** Next.js chat, streamed tool trace, editable preferences, cart and confirmation/status panels implemented. Search intent can use Gemini when `GEMINI_API_KEY` is configured; deterministic routing remains the fallback.
- **M6:** 40-intent API/MCP evaluation runner implemented; run it locally to generate the current dataset-specific summary.

### AI usage log

- Search intent can use Gemini `gemini-3.5-flash-lite` when `GEMINI_API_KEY` is set in the web environment. The current message and up to six recent chat messages are sent for intent parsing; session tokens, passwords, profile, and database data are not sent. Set the key in Vercel Project Settings > Environment Variables to enable it in production.
- Google AI Studio's free-tier data terms may allow submitted content to be used to improve Google products. Review Google's current terms before enabling Gemini for real customer conversations; use an appropriate paid tier for sensitive traffic.
- Without a Gemini key, the deterministic parser remains available. Gemini classifies search intent and extracts terms/filters; it cannot execute MCP tools or place an order. App code calls the existing per-user MCP tools, while backend guardrails and explicit confirmation remain authoritative.
- The evaluation planner remains deterministic and reports $0 model cost. Live chat intent parsing uses Gemini only when configured, so its latency and cost depend on the selected model and account tier.
- Restaurant/menu text is marked untrusted by the backend; UI and router treat it as data.
- The browser receives only the session token it needs. MCP calls are proxied through the Next.js server route to the configured backend.
