import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

export type SignalState = 'PENDING' | 'ACTIVE' | 'CLOSED';
export type SignalSide = 'LONG' | 'SHORT';
export type SignalEventType = 'CREATED' | 'EP' | 'TP' | 'SL' | 'MANUAL_CLOSE';
export type CloseReason = 'TP' | 'SL' | 'MANUAL';

export interface PersistedSignal {
  signal_id: string;
  dedupe_key: string;
  telegram_message_id: number | null;
  exchange: string;
  exchange_label: string;
  chain: string;
  symbol: string;
  pair_label: string;
  ticker: string;
  quote_ticker: string;
  timeframe: string;
  side: SignalSide;
  leverage: number;
  leverage_label: string;
  entry_price: number;
  stop_loss_price: number;
  take_profit_price: number;
  sl_pct: number;
  tp_pct: number;
  confluence_score: number;
  deltariver_comment: string;
  formatted_line: string;
  telegram_text: string;
  state: SignalState;
  close_reason: CloseReason | null;
  ep_sent: boolean;
  sl_sent: boolean;
  tp_sent: boolean;
  last_price: number | null;
  pair_address: string | null;
  created_at: number;
  updated_at: number;
  activated_at: number | null;
  closed_at: number | null;
}

export interface CreateSignalInput {
  signal_id: string;
  dedupe_key: string;
  telegram_message_id?: number | null;
  exchange: string;
  exchange_label: string;
  chain: string;
  symbol: string;
  pair_label: string;
  ticker: string;
  quote_ticker: string;
  timeframe: string;
  side: SignalSide;
  leverage: number;
  leverage_label: string;
  entry_price: number;
  stop_loss_price: number;
  take_profit_price: number;
  sl_pct: number;
  tp_pct: number;
  confluence_score: number;
  deltariver_comment: string;
  formatted_line: string;
  telegram_text: string;
  pair_address?: string | null;
  last_price?: number | null;
}

export interface SignalEventRow {
  signal_id: string;
  event_type: SignalEventType;
  trigger_price: number | null;
  telegram_message_id: number | null;
  warning: string | null;
  created_at: number;
}

interface RawSignalRow {
  signal_id: string;
  dedupe_key: string;
  telegram_message_id: number | null;
  exchange: string;
  exchange_label: string;
  chain: string;
  symbol: string;
  pair_label: string;
  ticker: string;
  quote_ticker: string;
  timeframe: string;
  side: SignalSide;
  leverage: number;
  leverage_label: string;
  entry_price: number;
  stop_loss_price: number;
  take_profit_price: number;
  sl_pct: number;
  tp_pct: number;
  confluence_score: number;
  deltariver_comment: string;
  formatted_line: string;
  telegram_text: string;
  state: SignalState;
  close_reason: CloseReason | null;
  ep_sent: number;
  sl_sent: number;
  tp_sent: number;
  last_price: number | null;
  pair_address: string | null;
  created_at: number;
  updated_at: number;
  activated_at: number | null;
  closed_at: number | null;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DB_DIR = path.resolve(__dirname, '..', 'data');

function mapRow(row: RawSignalRow): PersistedSignal {
  return {
    ...row,
    ep_sent: Boolean(row.ep_sent),
    sl_sent: Boolean(row.sl_sent),
    tp_sent: Boolean(row.tp_sent),
  };
}

export class SignalStore {
  private readonly db: DatabaseSync;
  public readonly dbPath: string;

  constructor(customPath?: string) {
    fs.mkdirSync(DEFAULT_DB_DIR, { recursive: true });
    if (customPath) {
      const resolved = path.resolve(customPath);
      if (!resolved.startsWith(DEFAULT_DB_DIR + path.sep) && customPath !== ':memory:') {
        throw new Error('SQLite path must stay inside the data directory.');
      }
      this.dbPath = customPath === ':memory:' ? ':memory:' : resolved;
    } else {
      this.dbPath = path.join(DEFAULT_DB_DIR, 'signals.sqlite');
    }

    this.db = new DatabaseSync(this.dbPath);
    this.init();
  }

  private init() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS signals (
        signal_id TEXT PRIMARY KEY,
        dedupe_key TEXT NOT NULL UNIQUE,
        telegram_message_id INTEGER,
        exchange TEXT NOT NULL,
        exchange_label TEXT NOT NULL,
        chain TEXT NOT NULL,
        symbol TEXT NOT NULL,
        pair_label TEXT NOT NULL,
        ticker TEXT NOT NULL,
        quote_ticker TEXT NOT NULL,
        timeframe TEXT NOT NULL,
        side TEXT NOT NULL CHECK (side IN ('LONG', 'SHORT')),
        leverage INTEGER NOT NULL,
        leverage_label TEXT NOT NULL,
        entry_price REAL NOT NULL,
        stop_loss_price REAL NOT NULL,
        take_profit_price REAL NOT NULL,
        sl_pct REAL NOT NULL,
        tp_pct REAL NOT NULL,
        confluence_score INTEGER NOT NULL,
        deltariver_comment TEXT NOT NULL,
        formatted_line TEXT NOT NULL,
        telegram_text TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('PENDING', 'ACTIVE', 'CLOSED')),
        close_reason TEXT CHECK (close_reason IS NULL OR close_reason IN ('TP', 'SL', 'MANUAL')),
        ep_sent INTEGER NOT NULL DEFAULT 0,
        sl_sent INTEGER NOT NULL DEFAULT 0,
        tp_sent INTEGER NOT NULL DEFAULT 0,
        last_price REAL,
        pair_address TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        activated_at INTEGER,
        closed_at INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_signals_state ON signals(state);
      CREATE INDEX IF NOT EXISTS idx_signals_symbol ON signals(symbol);

      CREATE TABLE IF NOT EXISTS signal_events (
        signal_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        trigger_price REAL,
        telegram_message_id INTEGER,
        warning TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (signal_id, event_type),
        FOREIGN KEY (signal_id) REFERENCES signals(signal_id) ON DELETE CASCADE
      );
    `);
  }

  public isHealthy(): boolean {
    try {
      const row = this.db.prepare('SELECT 1 AS ok').get() as { ok?: number } | undefined;
      return row?.ok === 1;
    } catch {
      return false;
    }
  }

  public createSignal(input: CreateSignalInput): { signal: PersistedSignal; created: boolean } {
    const existing = this.getByDedupeKey(input.dedupe_key);
    if (existing) {
      return { signal: existing, created: false };
    }

    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const ins = this.db
        .prepare(
          `INSERT OR IGNORE INTO signals (
            signal_id, dedupe_key, telegram_message_id,
            exchange, exchange_label, chain, symbol, pair_label, ticker, quote_ticker, timeframe,
            side, leverage, leverage_label, entry_price, stop_loss_price, take_profit_price,
            sl_pct, tp_pct, confluence_score, deltariver_comment, formatted_line, telegram_text,
            state, close_reason, ep_sent, sl_sent, tp_sent, last_price, pair_address,
            created_at, updated_at, activated_at, closed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', NULL, 0, 0, 0, ?, ?, ?, ?, NULL, NULL)`
        )
        .run(
          input.signal_id,
          input.dedupe_key,
          input.telegram_message_id ?? null,
          input.exchange,
          input.exchange_label,
          input.chain,
          input.symbol,
          input.pair_label,
          input.ticker,
          input.quote_ticker,
          input.timeframe,
          input.side,
          input.leverage,
          input.leverage_label,
          input.entry_price,
          input.stop_loss_price,
          input.take_profit_price,
          input.sl_pct,
          input.tp_pct,
          input.confluence_score,
          input.deltariver_comment,
          input.formatted_line,
          input.telegram_text,
          input.last_price ?? null,
          input.pair_address ?? null,
          now,
          now
        );

      const created = Number(ins.changes) > 0;
      if (created) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO signal_events (signal_id, event_type, trigger_price, telegram_message_id, warning, created_at)
             VALUES (?, 'CREATED', ?, ?, NULL, ?)`
          )
          .run(input.signal_id, input.entry_price, input.telegram_message_id ?? null, now);
      }

      this.db.exec('COMMIT');
      const saved = this.getByDedupeKey(input.dedupe_key);
      if (!saved) throw new Error('Failed to read persisted signal after insert.');
      return { signal: saved, created };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public setTelegramMessageId(signalId: string, messageId: number): void {
    this.db
      .prepare(
        `UPDATE signals SET telegram_message_id = ?, updated_at = ? WHERE signal_id = ?`
      )
      .run(messageId, Date.now(), signalId);
  }

  public updateLastPrice(signalId: string, price: number): void {
    this.db
      .prepare(`UPDATE signals SET last_price = ?, updated_at = ? WHERE signal_id = ?`)
      .run(price, Date.now(), signalId);
  }

  public getById(signalId: string): PersistedSignal | null {
    const row = this.db
      .prepare('SELECT * FROM signals WHERE signal_id = ?')
      .get(signalId) as RawSignalRow | undefined;
    return row ? mapRow(row) : null;
  }

  public getByDedupeKey(dedupeKey: string): PersistedSignal | null {
    const row = this.db
      .prepare('SELECT * FROM signals WHERE dedupe_key = ?')
      .get(dedupeKey) as RawSignalRow | undefined;
    return row ? mapRow(row) : null;
  }

  public listOpenSignals(): PersistedSignal[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM signals WHERE state IN ('PENDING', 'ACTIVE') ORDER BY created_at DESC LIMIT 100`
      )
      .all() as unknown as RawSignalRow[];
    return rows.map(mapRow);
  }

  public listSignals(includeClosed = false, limit = 50): PersistedSignal[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = includeClosed
      ? (this.db
          .prepare(`SELECT * FROM signals ORDER BY created_at DESC LIMIT ?`)
          .all(safeLimit) as unknown as RawSignalRow[])
      : (this.db
          .prepare(
            `SELECT * FROM signals WHERE state IN ('PENDING', 'ACTIVE') ORDER BY created_at DESC LIMIT ?`
          )
          .all(safeLimit) as unknown as RawSignalRow[]);
    return rows.map(mapRow);
  }

  public listEvents(signalId: string): SignalEventRow[] {
    return this.db
      .prepare(`SELECT * FROM signal_events WHERE signal_id = ? ORDER BY created_at ASC`)
      .all(signalId) as unknown as SignalEventRow[];
  }

  public countByState(): { pending: number; active: number; closed: number; total: number } {
    const rows = this.db
      .prepare(`SELECT state, COUNT(*) AS cnt FROM signals GROUP BY state`)
      .all() as unknown as Array<{ state: SignalState; cnt: number }>;
    const counts = { pending: 0, active: 0, closed: 0, total: 0 };
    for (const r of rows) {
      const c = Number(r.cnt);
      counts.total += c;
      if (r.state === 'PENDING') counts.pending = c;
      else if (r.state === 'ACTIVE') counts.active = c;
      else if (r.state === 'CLOSED') counts.closed = c;
    }
    return counts;
  }

  /**
   * Atomically transitions PENDING -> ACTIVE and acquires the (signal_id, 'EP') idempotency lock.
   * Returns updated signal if THIS caller won the transition, or null if already activated/sent.
   */
  public tryTransitionPendingToActive(
    signalId: string,
    triggerPrice: number,
    warning?: string
  ): PersistedSignal | null {
    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const evRes = this.db
        .prepare(
          `INSERT OR IGNORE INTO signal_events (signal_id, event_type, trigger_price, telegram_message_id, warning, created_at)
           VALUES (?, 'EP', ?, NULL, ?, ?)`
        )
        .run(signalId, triggerPrice, warning ?? null, now);

      if (Number(evRes.changes) === 0) {
        this.db.exec('ROLLBACK');
        return null;
      }

      const updRes = this.db
        .prepare(
          `UPDATE signals
           SET state = 'ACTIVE', ep_sent = 1, last_price = ?, activated_at = ?, updated_at = ?
           WHERE signal_id = ? AND state = 'PENDING' AND ep_sent = 0`
        )
        .run(triggerPrice, now, now, signalId);

      if (Number(updRes.changes) === 0) {
        this.db.exec('ROLLBACK');
        return null;
      }

      this.db.exec('COMMIT');
      return this.getById(signalId);
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Atomically transitions ACTIVE (or PENDING for MANUAL) -> CLOSED and acquires the (signal_id, event) lock.
   * Returns updated signal if THIS caller won the transition, or null if already closed/sent.
   */
  public tryTransitionToClosed(
    signalId: string,
    reason: CloseReason,
    triggerPrice: number,
    warning?: string
  ): PersistedSignal | null {
    const now = Date.now();
    const eventType: SignalEventType = reason === 'MANUAL' ? 'MANUAL_CLOSE' : reason;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.db
        .prepare('SELECT state, tp_sent, sl_sent FROM signals WHERE signal_id = ?')
        .get(signalId) as { state: SignalState; tp_sent: number; sl_sent: number } | undefined;

      if (!current || current.state === 'CLOSED') {
        this.db.exec('ROLLBACK');
        return null;
      }
      if (reason !== 'MANUAL' && (current.state !== 'ACTIVE' || current.tp_sent === 1 || current.sl_sent === 1)) {
        this.db.exec('ROLLBACK');
        return null;
      }

      const evRes = this.db
        .prepare(
          `INSERT OR IGNORE INTO signal_events (signal_id, event_type, trigger_price, telegram_message_id, warning, created_at)
           VALUES (?, ?, ?, NULL, ?, ?)`
        )
        .run(signalId, eventType, triggerPrice, warning ?? null, now);

      if (Number(evRes.changes) === 0) {
        this.db.exec('ROLLBACK');
        return null;
      }

      const tpSent = reason === 'TP' ? 1 : current.tp_sent;
      const slSent = reason === 'SL' ? 1 : current.sl_sent;

      const updRes = this.db
        .prepare(
          `UPDATE signals
           SET state = 'CLOSED', close_reason = ?, tp_sent = ?, sl_sent = ?, last_price = ?, closed_at = ?, updated_at = ?
           WHERE signal_id = ? AND state != 'CLOSED'`
        )
        .run(reason, tpSent, slSent, triggerPrice, now, now, signalId);

      if (Number(updRes.changes) === 0) {
        this.db.exec('ROLLBACK');
        return null;
      }

      this.db.exec('COMMIT');
      return this.getById(signalId);
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public attachEventMessageId(signalId: string, eventType: SignalEventType, messageId: number): void {
    this.db
      .prepare(
        `UPDATE signal_events SET telegram_message_id = ? WHERE signal_id = ? AND event_type = ?`
      )
      .run(messageId, signalId, eventType);
  }
}
