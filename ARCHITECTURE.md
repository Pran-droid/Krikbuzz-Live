# Krikbuzz Live — Architecture & Design

This document details the system architecture, WebSocket replay protocol, PostgreSQL/Redis data model, and engineering trade-offs behind **Krikbuzz Live**.

---

## 1. System Architecture Diagram

```mermaid
flowchart LR
    Client["Mobile PWA / Browser / Test Clients"] -->|"HTTPS & WSS (Single Origin)"| Entry["Nginx / Express Entrypoint (:PORT)"]
    Entry -->|"/"| Static["Next.js Static Export + Service Worker (web/out)"]
    Entry -->|"/api/* & /ws"| Api1["Server Instance 1 (Express + ws)"]
    Entry -->|"/api/* & /ws (G1 Docker)"| Api2["Server Instance 2 (Express + ws)"]
    Api1 <-->|"Pub/Sub + Rate Limit + Leader Lock"| Redis[("Redis 7 / Render Key Value")]
    Api2 <-->|"Pub/Sub + Rate Limit + Leader Lock"| Redis
    Api1 -->|"ACID Transactions & Replay Queries"| DB[("PostgreSQL 16")]
    Api2 -->|"ACID Transactions & Replay Queries"| DB
    Api1 -->|"Async Commentary / Moderation / Ask / Summary"| Gemini["Gemini API (gemini-3.1-flash-lite)"]
    Api1 -->|"Wicket Alerts (VAPID)"| Push["Browser Push Services (FCM/Mozilla)"]
```

---

## 2. Ball Emission & Non-Blocking AI Flow

Every delivery must reach all connected fans in `< 1s` without waiting on LLM network latency:

```mermaid
flowchart TD
    Tick["Simulator (<= 2.5s, Redis Leader Lock) or Admin POST /simulate"] --> Tx["PostgreSQL Transaction (SELECT ... FOR UPDATE)"]
    Tx --> Engine["buildNextBall() -> legal balls, overs, CRR, strike rotation"]
    Engine --> Insert["INSERT balls (monotonic seq) + UPDATE matches + settleOverPredictions()"]
    Insert --> Commit["COMMIT"]
    Commit --> Broadcast["Publish {type: 'ball', seq} via Redis Pub/Sub -> All WS Hubs (<50ms)"]
    Commit --> AsyncAI["Async Detached: Gemini 1-line commentary -> UPDATE balls -> Publish {type: 'commentary'}"]
    Commit --> AsyncInn["If innings ended (G2): Gemini 3-highlight summary -> Publish {type: 'innings_summary'}"]
    Commit --> AsyncPush["If isWicket (Bonus): web-push VAPID -> Browser Push Subscriptions"]
```

---

## 3. WebSocket Reconnect Replay Protocol (`REPLAYING -> LIVE`)

To eliminate both missed deliveries and out-of-order frames when live deliveries arrive while a reconnecting client is reading historical deliveries from PostgreSQL, every socket passes through a two-phase state machine in [hub.ts](./server/src/ws/hub.ts):

```mermaid
sequenceDiagram
    participant C as Client (/ws?matchId=demo&since=40)
    participant H as WS Hub (State: REPLAYING)
    participant DB as PostgreSQL
    participant R as Redis Pub/Sub

    C->>H: Connect (since=40)
    Note over H: Register slot in REPLAYING state (lastSentSeq=40, buffer=[])
    H->>DB: SELECT * FROM balls WHERE match_id='demo' AND seq > 40 ORDER BY seq ASC
    R-->>H: Live ball seq=43 arrives mid-query -> pushed into slot.buffer
    DB-->>H: Returns balls seq=41, 42
    H->>C: Send seq=41, 42 (lastSentSeq=42)
    H->>H: Drain slot.buffer sorted ascending (send seq > 42 -> seq=43, lastSentSeq=43)
    H->>DB: Re-check DB for seq > 43 (loop until empty)
    Note over H: Transition state -> LIVE
    R-->>H: Live ball seq=44
    H->>C: Send seq=44 (deduped via seq > lastSentSeq)
```

---

## 4. Data Model

### PostgreSQL Schema ([001_init.sql](./server/src/db/migrations/001_init.sql))

| Table | Purpose | Key Columns & Constraints |
| :--- | :--- | :--- |
| `users` | Authentication & RBAC | `id` (UUID PK), `email` (UNIQUE), `password_hash` (`scrypt`), `name`, `role` (`'fan' \| 'admin'`) |
| `matches` | Match state & monotonic sequencer | `id` (PK, `'demo'`), `max_overs`, `status` (`'live' \| 'completed'`), `cycle`, `next_seq`, `current_innings`, `target`, `result_text` |
| `balls` | Sequenced delivery ledger | `match_id`, `cycle`, `seq`, `innings`, `over_num`, `ball_in_over`, `is_legal`, `batter`, `non_striker`, `bowler`, `runs_batter`, `runs_extras`, `extra_type`, `total_runs`, `is_wicket`, `team_runs`, `team_wickets`, `legal_balls`, `commentary` — `UNIQUE(match_id, seq)`, index `(match_id, cycle, seq)` |
| `predictions` | Over run-bucket picks | `match_id`, `cycle`, `user_id`, `innings`, `over_num`, `bucket` (`'0-5' \| '6-10' \| '11+'`), `points_awarded` (`10 \| 3 \| 0`) — `UNIQUE(match_id, cycle, user_id, innings, over_num)` |
| `chat_messages` | Moderated fan chat | `id`, `match_id`, `user_id`, `user_name`, `text`, `created_at` — index `(match_id, created_at DESC)` |
| `innings_summaries` | G2 AI innings recaps | `match_id`, `cycle`, `innings`, `summary_text`, `highlights` (`JSONB`) — `UNIQUE(match_id, cycle, innings)` |
| `push_subscriptions` | Bonus Web Push endpoints | `id`, `user_id`, `endpoint` (UNIQUE), `keys_json` (`JSONB`) |
| `app_settings` | Persistent runtime keys | `key` (PK, e.g. `'vapid_keys'`), `value` (`JSONB`) |

### Redis Keys & Channels ([client.ts](./server/src/redis/client.ts))
- **`krikbuzz:match:<matchId>` (Pub/Sub):** Cross-instance broadcast channel for `ball`, `commentary`, `chat`, `leaderboard`, `innings_summary`, and `match_reset` events.
- **`simulator:lock:demo` (String NX PX):** Distributed leader lock ensuring only one backend instance ticks the `demo` match simulator across replicas.
- **`ratelimit:chat:<matchId>:<userId>` (Sorted Set):** Sliding-window counter enforcing max 5 delivered chat messages per 10 seconds across all instances.
- **`ratelimit:chat-attempts:<userId>` & `ratelimit:ask:<actor>` (Sorted Sets):** Secondary abuse/flood protection before calling Gemini.

---

## 5. Key Trade-Offs & Decisions

1. **Single-Origin Express + Next.js Static Export vs. Split Netlify + Render:**
   - *Choice:* Compile Next.js (`output: 'export'`) into static HTML/JS/CSS served by the Express + `ws` Node process on one `$PORT`.
   - *Why:* Netlify cannot host long-lived WebSocket hubs or the 3s background simulator, and splitting origins breaks single-URL test suites. Static export keeps runtime memory on Render Free Tier around `~80–120 MB` (well below the 512 MB cap) instead of running Next SSR + Express together.
   - *Trade-off:* No per-request Next.js SSR; mitigated because live match data streams via REST + WebSockets and caches locally for offline PWA support.

2. **Monotonic `seq` Across Infinite `demo` Loops + `cycle` Pruning:**
   - *Choice:* `demo` increments `cycle` when looping to a new match, while `seq` increments monotonically forever (`1, 2, ...`). Older cycles (`< currentCycle - 1`) are pruned.
   - *Why:* Resetting `seq` back to `1` would break connected clients and reconnect queries (`since=<seq>`) across match rollovers, while retaining all cycles forever would bloat `?since=0` after days of looping.

3. **Deterministic Cricket Aggregation + Numeric Verification vs. Prompting Raw Ball Logs:**
   - *Choice:* `computeMatchFacts()` computes every batting, bowling, extras, over, and run-rate stat in deterministic TypeScript before calling Gemini at `temperature: 0`, and `verifyGroundedNumbers()` verifies every numeric token in the LLM output against `MATCH_DATA`.
   - *Why:* LLMs frequently miscount balls, ignore wides/no-balls in overs, or fabricate player career numbers. Code handles arithmetic and refusal gates; Gemini handles natural-language synthesis.

4. **Rate Limit Checked Before AI Moderation (Committed Only on Pass):**
   - *Choice:* Peek the 5-per-10s Redis sorted-set window *before* calling Gemini moderation, block if already `>= 5`, and record the timestamp (`ZADD`) only if moderation passes (`201`).
   - *Why:* Prevents abusive spam from burning Gemini API quota while ensuring blocked `422` tests do not prematurely lock out legitimate follow-up messages.

5. **100,000-Fan Bottlenecks & Mitigations:**
   - **Socket FDs & Serialization CPU:** Already mitigated horizontally via Redis Pub/Sub (**G1**) and single `JSON.stringify()` per match broadcast in `hub.ts`. At 100k scale, run multiple WS gateway pods behind L4/L7 load balancing.
   - **Reconnect Thundering Herd on Postgres:** At 100k concurrent reconnects calling `?since=<seq>`, Postgres range queries saturate; mitigate by caching a sliding ring buffer of recent balls in Redis alongside the client's jittered backoff (`wsClient.ts`).
   - **Leaderboard & Prediction Settlement:** At 100k predictors per over, replace synchronous SQL `UPDATE` + `GROUP BY` reads with an async settlement queue and Redis Sorted Sets (`ZADD`/`ZREVRANGE`).
   - **LLM RPM & Chat Fan-out:** Ball commentary runs once per ball regardless of viewer count; at 100k users, cache common `/ask` responses per `seq` in Redis and shard/throttle chat rooms.
