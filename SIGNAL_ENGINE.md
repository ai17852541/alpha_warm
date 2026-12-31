# ALPHA SWARM Signal & Telegram Lifecycle Engine

Real-time Node.js + TypeScript signal engine integrated into `server.ts` with SQLite persistence (`node:sqlite`), rate-limited Telegram delivery queue (`429` retry/backoff), threaded `EP` / `SL` / `TP` replies with `@username` mentions, and WebSocket + REST/DexScreener price watching.

## Environment Variables (`.env.example`)
Set these in AI Studio **Secrets** (never commit secrets):
- `TELEGRAM_BOT_TOKEN` — BotFather API token (server-side only).
- `TELEGRAM_CHAT_ID` — Target user, group, or channel chat ID.
- `TELEGRAM_MENTION_HANDLE` — Optional handle mentioned in threaded `EP` / `SL` / `TP` replies (e.g. `@trader`).
- `MAX_LEVERAGE` — Optional cap on auto-calculated isolated leverage (default `12`, also bounded safely for a 6% stop-loss buffer).
- `WS_PROVIDER_URL` — Optional custom WebSocket price ticker URL (`wss://...`). Defaults to Binance combined `miniTicker` WebSocket with automatic REST/DexScreener fallback.

## Canonical Signal Format
`SOL/USDT LONG · 11x Isolated (Auto) · Entry $60.8600 · SL 6% · TP 12%`

Defaults: **Stop Loss = 6%**, **Take Profit = 12%**, automatic isolated leverage computed from confluence score, realized bar volatility, exchange type, and `MAX_LEVERAGE`.

## Lifecycle States & Threaded Replies
- `PENDING` → sends main signal message, saves `telegram_message_id` in SQLite (`data/signals.sqlite`).
- `PENDING → ACTIVE` (EP hit): `⚡ EP HIT @username — SOL/USDT @ $60.8600 (Position Active)`
- `ACTIVE → CLOSED` (TP hit): `🎯 TP HIT @username — SOL/USDT (+12.0% target reached)`
- `ACTIVE → CLOSED` (SL hit): `🛑 SL HIT @username — SOL/USDT (-6.0% stop triggered)`

Atomic SQLite `BEGIN IMMEDIATE` transactions and `PRIMARY KEY (signal_id, event_type)` locks prevent duplicate alerts on reconnects or wicks. Same-candle crossings evaluate `PENDING → EP` first, log `[AMBIGUITY]` warnings, and resolve simultaneous SL/TP conservatively (`SL`).

## REST Endpoints (also aliased under `/api/...`)
- `GET /health` — SQLite, WebSocket watcher, Telegram config, queue depth, signal counts.
- `POST /signals` — Validate & create a tracked signal, compute auto-leverage + SL 6% / TP 12%, persist in SQLite, send via Telegram queue.
- `GET /signals/active` — List `PENDING` and `ACTIVE` signals (`?includeClosed=1` includes history + events).
- `POST /signals/:id/close` — Atomically close a signal (`MANUAL`, `TP`, or `SL`) and send a threaded Telegram reply.

## Quick Verification Commands
```bash
# 1. Check health
curl -s http://localhost:3000/health | jq .

# 2. Create a tracked signal (set "sendTelegram": false for dry run)
curl -s -X POST http://localhost:3000/signals \
  -H "Content-Type: application/json" \
  -d '{
    "pair": "SOL/USDT",
    "chain": "SOL",
    "exchange": "binance",
    "side": "LONG",
    "entryPrice": 60.86,
    "confluenceScore": 84,
    "deltariverComment": "Bullish engulfing absorption at POC on elevated volume.",
    "sendTelegram": false
  }' | jq .

# 3. List active/pending signals and lifecycle events
curl -s "http://localhost:3000/signals/active?includeClosed=1" | jq .

# 4. Close a signal
curl -s -X POST http://localhost:3000/signals/<signal_id>/close \
  -H "Content-Type: application/json" \
  -d '{"reason":"MANUAL"}' | jq .
```
