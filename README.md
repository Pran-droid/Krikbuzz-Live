# Krikbuzz Live — Real-Time AI Cricket Match Centre

**Live URL:** `https://krikbuzz-live-3nq5.onrender.com/`  
**Architecture Deep Dive:** [ARCHITECTURE.md](./ARCHITECTURE.md)

A mobile-first, real-time cricket match centre featuring sub-second WebSocket delivery, ordered reconnect replay, over-run predictions with a live leaderboard, rate-limited & AI-moderated fan chat, grounded "Ask the match" Q&A, offline PWA scorecard caching, Wicket Web Push notifications, and Voice Q&A.

---

## Feature Status

| Area | Requirement | Status | Implementation |
| :--- | :--- | :--- | :--- |
| **M1** | Auth & server-enforced roles (`fan` / `admin`) | Done (Live) | `scrypt` password hashing, Bearer JWT, forced `fan` on signup, `requireAdmin` on `/simulate` |
| **M2** | Sequenced ball feed, legal-ball overs, CRR, always-live `demo` loop | Done (Live) | Atomic Postgres `seq` + `cycle` rollover, deterministic cricket domain engine |
| **M3** | Sub-second WebSocket fan-out (50+ clients) & ordered reconnect replay | Done (Live) | `/ws?matchId=<id>&since=<seq>` `REPLAYING -> LIVE` buffer + client backoff (`wsClient.ts`) |
| **M4** | Over predictions (`0-5`, `6-10`, `11+`), over-start lock, `10/3/0` scoring, leaderboard | Done (Live) | DB `UNIQUE(match_id, cycle, user_id, innings, over_num)` + live settlement |
| **M5** | Realtime fan chat, `5/10s` rate limit (`429`), AI moderation (`422`) | Done (Live) | Redis sliding-window limiter + Gemini moderation + deterministic abuse pre-filter |
| **M6** | Non-blocking 1-line AI ball commentary & grounded Ask-the-match with refusals | Done (Live) | Async Gemini commentary + `computeMatchFacts()` + `verifyGroundedNumbers()` |
| **M7** | Mobile-first UI, loading/empty/error states, keyboard & screen-reader basics | Done (Live) | Next.js `shadcn/ui`, skip link, `aria-live="polite"` scoreboard, responsive tabs |
| **G1** | Scale WS hub across 2 instances with Redis Pub/Sub | Done (Docker / Tests) | Verified via 2-instance `apiContract.test.ts` and `docker-compose.yml` + Nginx *(Render Free runs 1 web instance connected to Redis)* |
| **G2** | AI innings summary with 3 highlights at innings end | Done (Live) | Stored in `innings_summaries`, broadcast via WS, shown in `BallFeed` |
| **Bonus 1** | Push notifications for wickets | Done (Live) | `web-push` VAPID + Service Worker `push` + deduplicated live alert fallback |
| **Bonus 2** | Offline PWA for the scorecard | Done (Live) | `manifest.webmanifest`, `sw.js` network-first cache, `localStorage` snapshot |
| **Bonus 3** | Voice "Ask the match" | Done (Live) | Web Speech API (`SpeechRecognition`) voice input + optional `speechSynthesis` readout |

---

## Required Endpoints & Contract

| Endpoint / Channel | Method / Params | Behavior / Response |
| :--- | :--- | :--- |
| `/api/health` | `GET` | `{ "status": "ok" }` |
| `/api/auth/signup` | `POST { email, password, name }` | `201 { "token", "user" }` (always creates `fan` role) |
| `/api/auth/login` | `POST { email, password }` | `200 { "token", "user" }` (Bearer token auth) |
| `/api/matches` | `GET` | `{ "matches": [...] }` (includes live `demo` match, scoreboard facts, `nextPredictableOver`) |
| `/api/matches/:id/balls?since=<seq>` | `GET` | `{ "balls": [...] }` (every ball with `seq > since`, ascending) |
| `/ws?matchId=<id>&since=<seq>` | `WebSocket` | Replays missed balls in order before live ones (`type: "ball"`, increasing `seq`) |
| `/api/matches/:id/predictions` | `POST { innings, over, bucket }` | Auth required; `0-5`, `6-10`, or `11+`; locked on over start; 1 per fan per over |
| `/api/matches/:id/leaderboard` | `GET` | `{ "leaderboard": [...] }` |
| `/api/matches/:id/chat` | `POST { text }` | Auth required; 5 msgs / 10s (`429`); AI moderation (`422`); WS broadcast |
| `/api/matches/:id/ask` | `POST { question }` | `{ "answer": "..." }` strictly grounded in stored data |
| `/api/matches/:id/simulate` | `POST` | **Admin only** (`401` unauthenticated, `403` fan, `200` admin) |

---

## Test Logins & Roles

- **Fan account (Self-Signup):** Open the app → **Sign In → Sign Up** (or `POST /api/auth/signup` with `{ email, password, name }`). Server always assigns `role: "fan"`.
- **Seeded Admin account:** Seeded automatically on startup from `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
  - **Local dev default** (defined in `.env.example`): `admin@krikbuzz.live` / `AdminPass123!`
  - **Live Render deployment:** `admin@krikbuzz.live` with the `ADMIN_PASSWORD` configured in Render Environment variables (not committed to git).

---

## Setup & `.env.example`

### Environment Variables ([.env.example](./.env.example))
Copy `.env.example` to `.env` for local runs:
```bash
cp .env.example .env
```

| Variable | Description | Default / Example |
| :--- | :--- | :--- |
| `PORT` | HTTP + WebSocket port | `4000` |
| `DATABASE_URL` | PostgreSQL 16 connection string | `postgres://krikbuzz:krikbuzz@localhost:5433/krikbuzz` |
| `REDIS_URL` | Redis / Valkey URL (optional locally; required for G1 & Render) | `redis://localhost:6379` |
| `JWT_SECRET` | Signing secret for Bearer tokens | `replace-with-a-strong-32-char-secret-for-prod` |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Seeded `admin` account credentials | `admin@krikbuzz.live` / `AdminPass123!` |
| `GEMINI_API_KEY` | Google Gemini API key | *(empty in example; set locally or in Render)* |
| `GEMINI_MODEL` | Gemini model ID | `gemini-3.1-flash-lite` |
| `DEMO_BALL_INTERVAL_MS` | Simulator ball interval (clamped `500–3000 ms`) | `2500` |
| `DEMO_MAX_OVERS` | Overs per innings in `demo` match | `6` |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | Optional Web Push VAPID keys (auto-persisted in Postgres if blank) | *(optional)* |

### 1. Docker Compose (2-Instance G1 Stack: Postgres + Redis + `api-1` + `api-2` + Nginx)
```bash
docker compose up --build
```
Open `http://localhost:8080` — Nginx load-balances HTTP and WebSocket connections across `api-1` and `api-2` synced via Redis Pub/Sub.

### 2. Local Node Development
```bash
npm install
npm run build
npm start
```
Or run frontend and backend in watch mode in separate terminals:
```bash
npm run dev:server
npm run dev:web
```

### 3. Automated Tests
```bash
npm test              # Unit tests: cricket scoring, predictions, AI guardrails
npm run test:contract # Contract tests: auth/roles, 50-client WS (<1s), replay, G1 2-instance Redis Pub/Sub
```

---

## Render Free Tier Deployment

Configured via [render.yaml](./render.yaml):
- `krikbuzz-live`: Node Web Service (`plan: free`, `NODE_OPTIONS=--max-old-space-size=440`, `healthCheckPath: /api/health`)
- `krikbuzz-db`: PostgreSQL 16 (`plan: free`)
- `krikbuzz-redis`: Render Key Value (`plan: free`, `ipAllowList: []`)

> **Render Free Tier Note:** Free web services spin down after 15 minutes of no incoming traffic (~30–60s cold wake-up on the next request). Migrations and the `demo` simulator resume automatically on boot.

---

## AI Usage Log

| Phase | Tool / Model Used | How It Was Used & Human Verification |
| :--- | :--- | :--- |
| **Architecture & Planning** | Antigravity AI Assistant | Designed single-origin Render Free Tier layout, monotonic `seq` + `cycle` model, and `REPLAYING -> LIVE` WS state machine; reviewed and approved architecture plan before coding. |
| **Backend & Frontend Implementation** | Antigravity AI Assistant + `shadcn` / `playwright` MCP | Scaffolded Express + `ws` + PostgreSQL + Redis backend and Next.js + `shadcn/ui` PWA frontend; reviewed all SQL constraints, rate-limit ordering, and auth middleware. |
| **Runtime AI Debugging** | Antigravity AI Assistant + Gemini SDK (`@google/genai`) | Diagnosed `gemini-2.5-flash` returning `404 NOT_FOUND` on the active key; benchmarked `gemini-3.5-flash-lite` vs `gemini-3.1-flash-lite` (`thinkingBudget: 0`, ~560–740 ms) and added automatic `404` model fallback + numeric grounding checks. |
| **Verification** | Vitest + Supertest + Playwright + Live Audit Scripts | Verified unit tests, 50-client WS latency/replay, 2-instance Redis Pub/Sub, mobile/desktop UI, Service Worker caching, and live Render endpoints end-to-end. |
