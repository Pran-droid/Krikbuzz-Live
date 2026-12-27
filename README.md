# Krikbuzz Live — Real-Time AI Cricket Match Centre

A mobile-first, real-time cricket match centre featuring sub-second WebSocket delivery, ordered reconnect replay, over-run predictions with a live leaderboard, rate-limited & AI-moderated fan chat, grounded "Ask the match" Q&A, offline PWA scorecard caching, Wicket Web Push notifications, and Voice Q&A.

---

## Architecture Overview

- **Single-Origin Deployment (`/` + `/api/*` + `/ws`):** Express + TypeScript serves the static-exported Next.js (`shadcn/ui` + Tailwind CSS) PWA bundle alongside all REST routes and the native `ws` WebSocket hub on one port (`$PORT`). This eliminates CORS issues, keeps runtime memory well under Render Free Tier's 512 MB cap (`~80–120 MB`), and lets automated testers hit one live URL.
- **Persistent Storage (`PostgreSQL`):** Stores users, matches, monotonically sequenced deliveries (`balls`), unique over predictions (`predictions`), chat messages (`chat_messages`), innings summaries (`innings_summaries`), and Web Push subscriptions (`push_subscriptions`).
- **Horizontal WS Scaling (`Redis Pub/Sub` — G1):** `createPubSubBus` maintains 2 `ioredis` connections per instance (publisher + subscriber) so ball deliveries, AI commentary updates, chat messages, and leaderboard updates fan out across multiple backend instances (`api-1`, `api-2` behind Nginx in `docker-compose.yml`).
- **Leader-Locked Simulator:** A Redis distributed lock (`simulator:lock:demo`) guarantees only one backend instance emits a delivery every `2.5s` (`DEMO_BALL_INTERVAL_MS`), looping infinitely across match cycles while keeping `seq` strictly monotonically increasing forever.
- **AI Engine (`Gemini 3.1 Flash-Lite` via `@google/genai`):**
  - **Per-ball commentary (M6a):** Runs asynchronously *after* DB commit and WS fan-out so it never blocks live delivery.
  - **Chat moderation (M5):** Runs *after* the 5 msgs / 10s rate limit and blocks abusive content with HTTP `422` while allowing normal cricket banter.
  - **Ask the match (M6b):** Computes deterministic match aggregates in code (`computeMatchFacts`), enforces scope/refusal rules, and validates response numbers against `MATCH_DATA` (`verifyGroundedNumbers`).
  - **Innings Summary (G2):** Generates a summary with 3 grounded highlights at the end of each innings.

---

## API & WebSocket Contract

| Endpoint / Channel | Method / Params | Behavior / Response |
| :--- | :--- | :--- |
| `/api/health` | `GET` | `{ "status": "ok" }` |
| `/api/auth/signup` | `POST { email, password, name }` | `201 { "token", "user" }` (always creates `fan` role) |
| `/api/auth/login` | `POST { email, password }` | `200 { "token", "user" }` (Bearer token auth) |
| `/api/matches` | `GET` | `{ "matches": [...] }` (includes live `demo` match & full facts) |
| `/api/matches/:id/balls?since=<seq>` | `GET` | `{ "balls": [...] }` (every ball with `seq > since`, ascending) |
| `/ws?matchId=<id>&since=<seq>` | `WebSocket` | Replays missed balls in order before live ones (`type: "ball"`, increasing `seq`) |
| `/api/matches/:id/predictions` | `POST { innings, over, bucket }` | Auth required; `0-5`, `6-10`, or `11+`; locked on over start; 1 per fan per over |
| `/api/matches/:id/leaderboard` | `GET` | `{ "leaderboard": [...] }` |
| `/api/matches/:id/chat` | `POST { text }` | Auth required; 5 msgs / 10s (`429`); AI moderation (`422`); WS broadcast |
| `/api/matches/:id/ask` | `POST { question }` | `{ "answer": "..." }` strictly grounded in stored data |
| `/api/matches/:id/simulate` | `POST` | **Admin only** (`401` unauthenticated, `403` fan, `200` admin) |

---

## Local Development & 2-Instance G1 Setup

### 1. Docker Compose (Full Stack: Postgres + Redis + 2 WS Instances + Nginx)
```bash
cp .env.example .env
# Add your GEMINI_API_KEY in .env
docker compose up --build
```
Open `http://localhost:8080` — Nginx distributes HTTP and WebSocket connections across `api-1` and `api-2`, synced via Redis Pub/Sub.

### 2. Local Node Development
```bash
npm install
npm run build
npm start
```
For hot-reload frontend + backend in separate terminals:
```bash
npm run dev:server
npm run dev:web
```

### 3. Tests
```bash
npm test             # Pure unit tests (cricket rules, predictions, AI guardrails)
npm run test:contract # End-to-end contract, 50-client WS latency/replay, and 2-instance Redis Pub/Sub tests
```

---

## Render Free Tier Deployment

1. Push this repository to GitHub.
2. In Render, choose **New -> Blueprint** and select this repo (`render.yaml` is preconfigured).
3. Provide `GEMINI_API_KEY` and `ADMIN_PASSWORD` when prompted.
4. Render provisions:
   - `krikbuzz-live` (Node Web Service, `plan: free`, `NODE_OPTIONS=--max-old-space-size=440`)
   - `krikbuzz-db` (PostgreSQL 16, `plan: free`)
   - `krikbuzz-redis` (Render Key Value, `plan: free`)

> **Note on Render Free Tier:** Free Web Services spin down after 15 minutes of inactivity (~30–60s cold wake-up). On startup, `server` runs idempotent SQL migrations and automatically resumes the `demo` ball simulator.

---

## Walkthrough Architecture Notes

### 1. How a Reconnecting Fan Gets Missed Balls
In `server/src/ws/hub.ts`, each `/ws?matchId=<id>&since=<seq>` connection starts in a `replaying` state with an in-memory per-socket buffer (`lastSentSeq = since`). Before transitioning to `live`, the hub queries PostgreSQL for `seq > lastSentSeq ORDER BY seq ASC`, streams those historical deliveries, drains any concurrent live events captured in `buffer` where `seq > lastSentSeq`, and re-checks the DB once more before marking the socket `live`. On the client (`web/src/lib/wsClient.ts`), `lastSeq` is tracked continuously and passed back as `?since=<lastSeq>` on reconnects with jittered exponential backoff.

### 2. How We Stop the AI from Inventing Stats
In `server/src/services/aiService.ts`, the LLM **never computes stats from raw ball logs**. All batting/bowling scorecards, run rates, overs, over totals, fall of wickets, and rankings are computed deterministically by `computeMatchFacts()` (`server/src/domain/cricket.ts`). `answerMatchQuestion()` first runs an out-of-scope refusal check (rejecting career stats, weather, pitch reports, toss, future winners), sends only the exact `MATCH_DATA` JSON to Gemini at `temperature: 0`, and runs `verifyGroundedNumbers()` to verify every numeric token in the model output appears in `MATCH_DATA` before returning the answer (falling back to deterministic stat lookup if ungrounded).

### 3. What Breaks First at 100,000 Fans
1. **Single-node WebSocket limits & serialization CPU:** 100k sockets saturate file descriptors, socket buffers, and `JSON.stringify` overhead. *Mitigation:* Horizontal WS gateway pods behind L4/L7 load balancing via Redis Pub/Sub (implemented for 2 instances in **G1**), plus serializing each payload **once** per broadcast (already implemented in `hub.ts`).
2. **Reconnect thundering herd on PostgreSQL:** 100k clients dropping and reconnecting simultaneously with `?since=<seq>` would overwhelm Postgres with range scans. *Mitigation:* Cache the active match's recent ball ring buffer in Redis so reconnect replays avoid Postgres, paired with client reconnect jitter (implemented in `wsClient.ts`).
3. **LLM quota & chat amplification:** 100k fans hitting `/ask` or `/chat` simultaneously would exhaust Gemini RPM limits and cause $O(N)$ chat broadcast fan-out. *Mitigation:* Commentary is generated once per ball regardless of fan count; add Redis-cached FAQ responses per `seq`, strict per-user rate limiting (already implemented with Redis sorted sets), and chat room sharding/backpressure.
4. **Over-settlement DB locking:** Settling 100k prediction rows inside one transaction and sorting 100k leaderboard rows on read degrades latency. *Mitigation:* Move prediction scoring to an async worker queue and maintain live rankings in a Redis Sorted Set (`ZADD`/`ZREVRANGE`).
