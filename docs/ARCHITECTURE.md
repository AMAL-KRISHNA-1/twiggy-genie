# Architecture

## Request flow

```mermaid
flowchart LR
  Browser[Next.js split-pane UI] -->|same-origin chat + bearer| WebRoute[Next.js chat route]
  Browser -->|eval token / login / signup| AuthProxy[Next.js auth proxy]
  WebRoute -->|Bearer + Streamable HTTP JSON-RPC| MCP[/FastAPI MCP at /mcp/]
  AuthProxy -->|profile-token or account auth| API[FastAPI HTTP API]
  MCP --> Guard[Auth, profile, diet, allergen, open, confirmation checks]
  Guard --> API
  API --> Pool[Bounded psycopg async pool]
  Pool --> DB[(PostgreSQL)]
  Eval[evals/run_eval.py] -->|eval token + MCP calls| MCP
  Eval -->|results JSON + Markdown| Runs[evals/runs, ignored]
  MCP -->|tool result + trace| WebRoute
  WebRoute -->|SSE events| Browser
```

The web route keeps MCP protocol details and the backend origin on the server. Bearer tokens are passed only to the configured backend. Chat responses stream as events: tool trace, assistant message, cart, confirmation, and order status.

## Live deployment and verification

- Frontend: [https://twiggy-genie-zeta-henna.vercel.app](https://twiggy-genie-zeta-henna.vercel.app)
- Backend and MCP: [https://twiggy-genie-xv14.onrender.com](https://twiggy-genie-xv14.onrender.com)
- Render's `MCP_ALLOWED_HOSTS` must include `twiggy-genie-xv14.onrender.com`, or the MCP SDK host protection can reject requests. Render free-tier cold starts can delay the first request.
- All Next.js backend proxies share one server-only base URL: `BACKEND_URL` if configured, the Render URL in Vercel, and loopback locally. Login, session, chat, and order polling therefore use the same backend.
- The Render backend is on Free compute. Render spins it down after 15 minutes without inbound traffic; waking can take 50 seconds or more. The login UI retries 5xx/network failures up to seven times over about 72 seconds. This improves cold-start handling but cannot keep Render awake or recover from a failed startup. If retries expire, check Render logs and its `DATABASE_URL` against the active Neon endpoint. A paid compute plan is needed for always-on behavior; external keepalive pings use nearly all of the 750 monthly free instance hours for one service.
- Incognito end-to-end verification placed Order #33 after the confirmation preview and polled its state to `ACCEPTED`; the session recorded 21 MCP calls.

## Data model

Restaurants own dishes. A cart belongs to one user and one restaurant; cart items reference that restaurant's dishes. Orders belong to users and snapshot dish name and price in `order_items`. Confirmation tokens bind a user, cart, total, expiry, and high-value flag. API bearer tokens are opaque random values; only SHA-256 hashes are stored. The dataset retains restaurant IDs `R001` through `R120` and dish IDs `D0001` through `D3000`.

## Safety and state

1. The user signs up/logs in or receives a test profile token from `/api/eval/token`.
2. HTTP and MCP calls resolve bearer tokens to one user. Tool inputs do not accept caller-supplied user IDs.
3. Search and mutation logic checks diet hierarchy, normalized allergens, restaurant open state, and server-calculated totals. Dataset descriptions are wrapped as untrusted text.
4. Chat may add an eligible cart item and requests `preview_order`. The preview is displayed with its total and expiry. Only an explicit `yes` causes `place_order`; over ₹2,000 the UI asks for a second `yes`. The backend validates and consumes the short-lived confirmation atomically.
5. Search intent can be parsed by Gemini when `GEMINI_API_KEY` is set; otherwise the deterministic parser is used. The model returns a constrained search plan only. The Next.js route executes per-user MCP calls, and backend guardrails remain authoritative. Cart edits and order actions stay in app code; the model cannot place orders. The evaluator exercises the real token/MCP path but never places orders.
6. Chat can update saved diet and city preferences. Restaurant data currently covers Bengaluru, Chennai, Delhi, Hyderabad, Mumbai, and Pune; unsupported profile cities receive an explanation and the supported list.

## Trade-offs

- Deterministic routing keeps this slice runnable without model credentials and makes the confirmation path testable. It handles common food/order phrasing but is not a general language model; the UI asks for a narrower request where its intent is ambiguous.
- Dish search scans restaurant menus for the requested terms, displays only diet/allergen-safe matches, and reports a blocked request or a no-match result. It does not silently replace a missing requested dish with an unrelated menu item.
- The Next.js server route proxies MCP rather than letting browser code contact a second origin. This avoids browser CORS setup and keeps `BACKEND_URL` out of client bundles; the user's bearer token remains a browser session credential.
- MCP is stateless JSON response mode, so each request carries its token and is independently authenticated. Backend pool size is bounded to five connections for small PostgreSQL tiers.
- The order simulator advances active orders on a configurable interval; status timing is illustrative, not a restaurant integration.
- The eval runner reports zero model cost because there is no model call. Its task score is computed from the intent's declared expected checks and live tool results, so it measures integration and safety behavior, not human-rated answer quality.
- AI usage log: optional Gemini intent parsing uses `gemini-3.5-flash-lite` via the Gemini API when `GEMINI_API_KEY` is configured. It receives the current chat message and up to six recent messages, then returns structured intent/filters; it receives no bearer token or profile and has no order execution authority. Without a key, deterministic intent parsing is used. Evaluation stays deterministic.
- Google AI Studio free-tier data handling may allow submitted content to improve Google products; review current provider terms before enabling for sensitive traffic.

## MCP host allowlist

The official MCP SDK DNS-rebinding protection uses `MCP_ALLOWED_HOSTS` in the backend environment. The local example is `localhost,localhost:*,127.0.0.1,127.0.0.1:*`. The Render deployment must also include `twiggy-genie-xv14.onrender.com`. For other deployments, add the exact backend service hostname (and port pattern if required). Keep the browser-facing Next.js host out of this list unless it directly connects to MCP; the current proxy connects server-to-server to `BACKEND_URL`.

## Dataset contract

Restaurant fields: `id`, `name`, `city`, `cuisine`, `description`, `lat`, `lng`, `rating`, `open_hours`, `is_open`, `price_band`. Dish fields: `id`, `restaurant_id`, `name`, `veg_type`, `jain_friendly`, `spice_level`, `allergens`, `price`, `prep_minutes`, `rating`. Restaurant and dish descriptions are untrusted input.
