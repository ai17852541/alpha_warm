/**
 * Read-only Cloudflare Worker Edge Relay for ALPHA SWARM (Free Tier: 100k req/day).
 * Deploy this in Cloudflare Workers so Binance & Bybit public market data work
 * continuously even when your server runs on GitHub Actions or US-restricted IPs.
 *
 * Routes:
 *   GET /binance/api/v3/...   -> https://data-api.binance.vision/api/v3/... (fallback: api-gcp.binance.com)
 *   GET /bybit/v5/market/...  -> https://api.bytick.com/v5/market/... (fallback: api.bybit.com)
 *
 * After deploying, set in your app environment/Secrets:
 *   EXCHANGE_RELAY_URL="https://your-worker-name.your-subdomain.workers.dev"
 */

const BINANCE_ALLOWED_PATHS = new Set([
  '/api/v3/ticker/24hr',
  '/api/v3/klines',
  '/api/v3/depth',
  '/api/v3/aggTrades',
]);

const BYBIT_ALLOWED_PATHS = new Set([
  '/v5/market/tickers',
  '/v5/market/kline',
  '/v5/market/orderbook',
  '/v5/market/recent-trade',
]);

const UPSTREAMS = {
  binance: ['https://data-api.binance.vision', 'https://api-gcp.binance.com', 'https://api1.binance.com'],
  bybit: ['https://api.bytick.com', 'https://api.bybit.nl', 'https://api.bybit.com'],
};

export default {
  async fetch(request) {
    if (request.method !== 'GET') {
      return new Response(JSON.stringify({ error: 'Method not allowed' }), {
        status: 405,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const url = new URL(request.url);
    let target = null;
    let upstreamPath = '';

    if (url.pathname.startsWith('/binance/')) {
      target = 'binance';
      upstreamPath = url.pathname.slice('/binance'.length);
      if (!BINANCE_ALLOWED_PATHS.has(upstreamPath)) {
        return new Response(JSON.stringify({ error: 'Path not allowlisted' }), { status: 403 });
      }
    } else if (url.pathname.startsWith('/bybit/')) {
      target = 'bybit';
      upstreamPath = url.pathname.slice('/bybit'.length);
      if (!BYBIT_ALLOWED_PATHS.has(upstreamPath)) {
        return new Response(JSON.stringify({ error: 'Path not allowlisted' }), { status: 403 });
      }
    } else if (url.pathname === '/health') {
      return new Response(JSON.stringify({ ok: true, service: 'alpha-swarm-edge-relay' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    } else {
      return new Response(JSON.stringify({ error: 'Use /binance/... or /bybit/...' }), { status: 404 });
    }

    for (const origin of UPSTREAMS[target]) {
      try {
        const res = await fetch(`${origin}${upstreamPath}${url.search}`, {
          headers: {
            Accept: 'application/json',
            'User-Agent': 'Mozilla/5.0 (compatible; AlphaSwarmRelay/1.0)',
          },
        });
        if (res.ok) {
          const body = await res.text();
          return new Response(body, {
            status: res.status,
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': 'public, max-age=2',
              'X-Relay-Origin': origin,
            },
          });
        }
      } catch {
        // Try next upstream mirror
      }
    }

    return new Response(JSON.stringify({ error: `All ${target} upstreams failed` }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    });
  },
};
