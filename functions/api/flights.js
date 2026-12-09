// Cloudflare Pages Function: GET /api/flights
//
// Live fares for the Guest Book travel planner. Google Flights has no public
// API, so this asks SerpApi's Google Flights engine and returns a trimmed
// result the page can draw. The API key never reaches the browser.
//
// Setup, once: Cloudflare dashboard → Pages → this project → Settings →
// Variables and Secrets → add SERPAPI_KEY (type: Secret) → redeploy.
//
// Query:  from=CPH  to=ZRH  out=2027-03-12  back=2027-03-16 (omit for one way)  cur=DKK
//
// Each uncached search spends one SerpApi search, so answers are cached at the
// edge for six hours and only same-origin page requests are served.

const CURRENCIES = ['DKK', 'EUR', 'USD', 'GBP', 'SEK', 'NOK', 'CHF', 'JPY', 'CAD'];
const HOURS_CACHED = 6;

const json = (body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(Date.parse(s));

function trimOption(o) {
  const legs = Array.isArray(o.flights) ? o.flights : [];
  if (!legs.length || typeof o.price !== 'number') return null;
  const first = legs[0], last = legs[legs.length - 1];
  const airlines = [...new Set(legs.map((l) => l.airline).filter(Boolean))];
  return {
    price: o.price,
    minutes: o.total_duration || legs.reduce((s, l) => s + (l.duration || 0), 0),
    stops: legs.length - 1,
    via: (o.layovers || []).map((l) => l.id).filter(Boolean),
    airlines,
    logo: o.airline_logo || first.airline_logo || null,
    dep: first.departure_airport?.time || null,
    arr: last.arrival_airport?.time || null,
    depCode: first.departure_airport?.id || null,
    arrCode: last.arrival_airport?.id || null,
  };
}

export async function onRequestGet({ request, env, waitUntil }) {
  // Only the site's own pages may spend the quota.
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return json({ ok: false, reason: 'forbidden' }, 403);

  const q = new URL(request.url).searchParams;
  const from = (q.get('from') || '').toUpperCase();
  const to = (q.get('to') || '').toUpperCase();
  const out = q.get('out') || '';
  const back = q.get('back') || '';
  const cur = CURRENCIES.includes((q.get('cur') || '').toUpperCase()) ? q.get('cur').toUpperCase() : 'DKK';

  if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to) || from === to) return json({ ok: false, reason: 'bad_airports' }, 400);
  if (!isDate(out) || (back && !isDate(back)) || (back && back < out)) return json({ ok: false, reason: 'bad_dates' }, 400);
  const today = new Date().toISOString().slice(0, 10);
  if (out < today) return json({ ok: false, reason: 'past_date' }, 400);

  if (!env.SERPAPI_KEY) return json({ ok: false, reason: 'no_key' }, 503);

  const canonical = new URL(request.url);
  canonical.search = new URLSearchParams({ from, to, out, back, cur }).toString();
  const cacheKey = new Request(canonical.toString(), { method: 'GET' });
  const cache = caches.default;
  const hit = await cache.match(cacheKey);
  if (hit) return hit;

  const api = new URL('https://serpapi.com/search.json');
  api.search = new URLSearchParams({
    engine: 'google_flights',
    departure_id: from,
    arrival_id: to,
    outbound_date: out,
    type: back ? '1' : '2',
    currency: cur,
    hl: 'en',
    gl: 'dk',
    api_key: env.SERPAPI_KEY,
    ...(back ? { return_date: back } : {}),
  }).toString();

  let data;
  try {
    const r = await fetch(api.toString(), { headers: { accept: 'application/json' } });
    data = await r.json();
    if (!r.ok && !data?.error) return json({ ok: false, reason: 'upstream', status: r.status }, 502);
  } catch (e) {
    return json({ ok: false, reason: 'upstream' }, 502);
  }

  // SerpApi reports "no flights for this query" as an error string; that is a
  // valid, cacheable answer. Anything about the key or the quota is not.
  if (data.error && !/hasn't returned any results|no results/i.test(data.error)) {
    return json({ ok: false, reason: /key|plan|searches|quota|limit/i.test(data.error) ? 'quota_or_key' : 'upstream', detail: String(data.error).slice(0, 200) }, 502);
  }

  const options = [...(data.best_flights || []), ...(data.other_flights || [])].map(trimOption).filter(Boolean).slice(0, 8);
  const pi = data.price_insights || {};
  const body = {
    ok: true,
    from, to, out, back: back || null, currency: cur, roundTrip: Boolean(back),
    options,
    insights: pi.lowest_price ? { lowest: pi.lowest_price, level: pi.price_level || null, typical: Array.isArray(pi.typical_price_range) ? pi.typical_price_range.slice(0, 2) : null } : null,
    url: data.search_metadata?.google_flights_url || null,
    checked: new Date().toISOString(),
  };
  const res = json(body, 200, { 'cache-control': `public, max-age=${HOURS_CACHED * 3600}` });
  waitUntil(cache.put(cacheKey, res.clone()));
  return res;
}
