import { formatTelegramReplyHtml } from '../src/utils/orderFlow.ts';

export interface TelegramQueueResult {
  sent: boolean;
  configured: boolean;
  messageId: number | null;
  error?: string;
  attempts: number;
  retryAfterMs?: number;
}

interface QueuedTask {
  text: string;
  parseMode: 'HTML' | 'PLAIN';
  replyToMessageId?: number | null;
  label: string;
  maxAttempts: number;
  resolve: (res: TelegramQueueResult) => void;
}

export function normalizeMentionHandle(raw?: string): string {
  const cleaned = (raw ?? '').trim().replace(/^@+/, '').replace(/[^a-zA-Z0-9_]/g, '');
  return cleaned ? `@${cleaned}` : '';
}

export function getTelegramEnv() {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? '';
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim() ?? '';
  const mentionHandle = normalizeMentionHandle(process.env.TELEGRAM_MENTION_HANDLE);
  const configured = token.length > 10 && chatId.length > 0;
  const chatPreview = chatId
    ? chatId.length > 4
      ? `${chatId.slice(0, 2)}•••${chatId.slice(-2)}`
      : '••••'
    : null;
  return {
    token,
    chatId,
    mentionHandle,
    configured,
    hasToken: token.length > 10,
    hasChatId: chatId.length > 0,
    chatPreview,
  };
}

export function formatLifecycleReply(params: {
  event: 'EP' | 'TP' | 'SL' | 'MANUAL_CLOSE';
  pairLabel: string;
  priceText: string;
  slPct: number;
  tpPct: number;
  mentionHandle?: string;
}): string {
  return formatTelegramReplyHtml({
    event: params.event,
    pairLabel: params.pairLabel,
    priceText: params.priceText,
    slPct: params.slPct,
    tpPct: params.tpPct,
    mentionHandle: params.mentionHandle ?? process.env.TELEGRAM_MENTION_HANDLE,
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Rate-limited FIFO Telegram Bot API queue with 429 retry_after handling,
 * exponential backoff on transient failures, and threaded reply_parameters support.
 */
export class TelegramQueue {
  private readonly queue: QueuedTask[] = [];
  private processing = false;
  private lastSendAt = 0;
  private readonly minSpacingMs = 1050;
  private readonly onLog?: (entry: {
    label: string;
    status: 'SENT' | 'SKIP' | 'ERR';
    detail: string;
    messageId?: number | null;
  }) => void;

  constructor(
    onLog?: (entry: {
      label: string;
      status: 'SENT' | 'SKIP' | 'ERR';
      detail: string;
      messageId?: number | null;
    }) => void
  ) {
    this.onLog = onLog;
  }

  public get depth(): number {
    return this.queue.length + (this.processing ? 1 : 0);
  }

  public enqueue(params: {
    text: string;
    label: string;
    parseMode?: 'HTML' | 'PLAIN';
    replyToMessageId?: number | null;
    maxAttempts?: number;
  }): Promise<TelegramQueueResult> {
    return new Promise((resolve) => {
      this.queue.push({
        text: params.text.trim().slice(0, 3500),
        parseMode: params.parseMode ?? 'HTML',
        replyToMessageId: params.replyToMessageId ?? null,
        label: params.label.slice(0, 72),
        maxAttempts: Math.max(1, Math.min(5, params.maxAttempts ?? 4)),
        resolve,
      });
      void this.drain();
    });
  }

  private async drain(): Promise<void> {
    if (this.processing) return;
    this.processing = true;

    try {
      while (this.queue.length > 0) {
        const task = this.queue.shift()!;
        const gap = Date.now() - this.lastSendAt;
        if (gap < this.minSpacingMs) {
          await sleep(this.minSpacingMs - gap);
        }
        const res = await this.deliverWithRetry(task);
        this.lastSendAt = Date.now();
        task.resolve(res);
      }
    } finally {
      this.processing = false;
    }
  }

  private async deliverWithRetry(task: QueuedTask): Promise<TelegramQueueResult> {
    const env = getTelegramEnv();
    if (!env.configured) {
      return {
        sent: false,
        configured: false,
        messageId: null,
        attempts: 0,
        error: 'Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in AI Studio Secrets to enable live Telegram delivery.',
      };
    }

    if (!task.text) {
      return {
        sent: false,
        configured: true,
        messageId: null,
        attempts: 0,
        error: 'Signal text is required.',
      };
    }

    let lastError = 'Telegram request failed';
    for (let attempt = 1; attempt <= task.maxAttempts; attempt++) {
      try {
        const payload: Record<string, unknown> = {
          chat_id: env.chatId,
          text: task.text,
          disable_web_page_preview: true,
        };
        if (task.parseMode === 'HTML') {
          payload.parse_mode = 'HTML';
        }
        if (task.replyToMessageId && Number.isInteger(task.replyToMessageId) && task.replyToMessageId > 0) {
          payload.reply_parameters = {
            message_id: task.replyToMessageId,
            allow_sending_without_reply: true,
          };
        }

        const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(env.token)}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(8000),
        });

        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          error_code?: number;
          description?: string;
          parameters?: { retry_after?: number };
          result?: { message_id?: number };
        };

        if (res.ok && data.ok) {
          const messageId = data.result?.message_id ?? null;
          this.onLog?.({
            label: task.label,
            status: 'SENT',
            detail: task.replyToMessageId ? 'Threaded reply delivered' : 'Delivered to Telegram',
            messageId,
          });
          return { sent: true, configured: true, messageId, attempts: attempt };
        }

        // Respect Telegram 429 retry_after strictly
        if (res.status === 429 || data.error_code === 429) {
          const retryAfterSec = Math.max(1, Math.min(30, Number(data.parameters?.retry_after ?? 2)));
          const waitMs = retryAfterSec * 1000 + 500;
          lastError = `Rate limited (429), retrying in ${retryAfterSec}s`;
          if (attempt < task.maxAttempts) {
            await sleep(waitMs);
            continue;
          }
          this.onLog?.({ label: task.label, status: 'ERR', detail: lastError });
          return {
            sent: false,
            configured: true,
            messageId: null,
            attempts: attempt,
            retryAfterMs: waitMs,
            error: lastError,
          };
        }

        lastError = data.description ?? `Telegram API returned HTTP ${res.status}`;
        if (res.status >= 500 && attempt < task.maxAttempts) {
          await sleep(800 * Math.pow(2, attempt - 1));
          continue;
        }

        this.onLog?.({ label: task.label, status: 'ERR', detail: lastError });
        return { sent: false, configured: true, messageId: null, attempts: attempt, error: lastError };
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Telegram network error';
        if (attempt < task.maxAttempts) {
          await sleep(800 * Math.pow(2, attempt - 1));
          continue;
        }
      }
    }

    this.onLog?.({ label: task.label, status: 'ERR', detail: lastError });
    return { sent: false, configured: true, messageId: null, attempts: task.maxAttempts, error: lastError };
  }
}
