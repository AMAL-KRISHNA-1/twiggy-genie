# Twiggy Genie Handoff

This note summarizes the completed Day 2 backend, Day 3 MCP, and Day 4 web/evaluation slices.

## Current slice: Genie web app and eval runner

- `web/` is a Next.js 16 + React 19 + Tailwind app with a split chat/cart view, eval-token/account sign-in, streamed MCP tool traces, order status polling, cart edits, and explicit confirmation.
- Search results show restaurant names, cities, cuisines, open state, and rating. Dish searches query menus and show safe matches as selectable cards; blocked or missing matches are explained instead of replaced with unrelated dishes.
- Deterministic routing is the fallback. If `GEMINI_API_KEY` is configured, Gemini parses search intent only; the Next.js route still makes authenticated MCP calls and the backend guardrails remain authoritative.
- Same-origin Next.js routes proxy auth, session/cart reads, chat/MCP calls, and order polling to `BACKEND_URL`. The browser's bearer token is used for backend requests; tool inputs do not accept user IDs.
- Chat can update saved diet and city preferences. Restaurant listings currently cover Bengaluru, Chennai, Delhi, Hyderabad, Mumbai, and Pune; unsupported profile cities get an explanation and the supported city list.
- A same-restaurant add preserves current items and adds the selected dish. Cross-restaurant additions are rejected with the attempted dish named, and the stale order preview is cleared.
- The order flow previews first and waits for an explicit user `yes`; totals above ₹2,000 require another `yes`. Quantity edits and swaps clear prior preview state.
- `evals/run_eval.py` loads the 40 dataset intents, issues a fresh `/api/eval/token` per case, and calls authenticated MCP search/menu/cart/preview tools. It never calls `place_order`; JSON and Markdown run summaries are written to ignored `evals/runs/`.
- Evaluation cost is $0 because no hosted model is called. Metrics measure expected intent checks and live MCP integration, not human-rated answer quality.
- `backend/scripts/run_dev.py` starts Uvicorn with a selector event loop on Windows so psycopg async startup works.
- The web dependency set is patched; the install audit reported zero vulnerabilities.
- Auth/session/chat/order proxies share a server-only backend URL resolver. It uses `BACKEND_URL`, defaults to Render in Vercel, and defaults to loopback locally. Login retries 5xx/network failures up to seven times over about 72 seconds and shows progress.
- Live frontend: `https://twiggy-genie-zeta-henna.vercel.app`; backend/MCP: `https://twiggy-genie-xv14.onrender.com`. Render `MCP_ALLOWED_HOSTS` must include `twiggy-genie-xv14.onrender.com`.
- Render is on Free compute and its dashboard warns that idle services spin down and first requests can take 50 seconds or more. The retry helps with ordinary cold starts but cannot keep the service awake or fix a startup/database failure. If the retry window expires, inspect Render logs and confirm its `DATABASE_URL` matches the active Neon endpoint. Always-on compute requires a paid plan; external pings use almost all of the 750 free instance hours for one continuously warm service.
- Incognito E2E verification placed Order #33, then polled it to `ACCEPTED` with 21 MCP calls.

## Repository and commit

- Repository: `https://github.com/AMAL-KRISHNA-1/twiggy-genie.git`
- Branch: `main`, tracking `origin/main`
- The Day 2, Day 3, web, eval, and follow-up UX fixes are pushed to `main`.
- Commit identity: `AMAL-KRISHNA-1 <172954601+AMAL-KRISHNA-1@users.noreply.github.com>`.

## Important files

- `backend/app/main.py`: FastAPI auth, profiles, restaurant/menu, cart/order APIs, order simulator, and authenticated Streamable HTTP MCP server.
- `backend/app/guardrails.py`: pure diet, allergen, high-value confirmation, and untrusted-text rules.
- `backend/app/db/schema.sql`, `backend/scripts/seed.py`, `backend/scripts/apply_schema.py`: database schema, dataset loader, and schema apply helper.
- `backend/scripts/run_dev.py`: Windows-compatible local Uvicorn launcher.
- `backend/tests/test_guardrails.py`, `backend/tests/test_commerce_api.py`, `backend/tests/test_mcp_server.py`: backend test coverage.
- `web/app/page.tsx`: responsive split-pane chat/cart/order UI and session state.
- `web/app/api/chat/route.ts`: SSE chat route and MCP tool router.
- `web/app/api/auth/route.ts`, `web/app/api/session/route.ts`, `web/app/api/orders/[id]/route.ts`: same-origin backend proxies.
- `evals/run_eval.py`: 40-intent API/MCP runner and summary writer.
- `README.md`, `docs/ARCHITECTURE.md`: setup, features, architecture, constraints, and evaluation instructions.

## Run locally

1. Keep `backend/.env` local and set `DATABASE_URL`, `JWT_SECRET`, and `MCP_ALLOWED_HOSTS` using `backend/.env.example` as a template.
2. Start backend from repo root with `python backend/scripts/run_dev.py` on Windows. It listens at `http://127.0.0.1:8000`.
3. In another terminal, `cd web`, copy `.env.example` to `.env.local` if needed, then run `npm install` and `npm run dev`.
4. Open `http://localhost:3000`. Use the quick eval profile or sign in/create an account.
5. With the backend running and dataset present, run `python evals/run_eval.py --base-url http://127.0.0.1:8000 --limit 40`. It saves timestamped metrics under ignored `evals/runs/` and places no orders.

## Feature status and checks

- M1/M2 auth, profiles, commerce, and orders: implemented. M3/M5 authenticated MCP and backend guardrails: implemented. The backend suite last passed 29 tests during the MCP slice.
- M4/G1 web app: implemented. `cd web; npm.cmd run typecheck` and `npm.cmd run build` passed with Next.js 16.5.3 / React 19.2.1.
- M6 evaluator: implemented and run against all 40 intents. Latest run: 39/40 expected checks passed (97.5%), 0 violations, 5.8 average MCP calls, 7,001.5 ms average latency, $0 model cost, and 0 orders. Intent 34 has no safe dish under ₹150 for its tree-nut-free profile in Hyderabad. Per-intent details are in ignored `evals/runs/`; rerun the command above to reproduce.
- Dataset files under `data/` and `backend/.env` are local-only and must not be staged.
