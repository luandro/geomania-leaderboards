const MODE_KEYS = new Set(["flag_guess", "capital_guess", "population_compare"]);
const DIFF_KEYS = new Set(["easy", "medium", "hard", "super_hard", "god_mode"]);

function kvKey(mode) {
  return `leaderboard:${mode}`;
}

function getClientIp(request) {
  const cfIp = request.headers.get("CF-Connecting-IP");
  if (cfIp) return cfIp;
  const xff = request.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return "unknown";
}

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

function corsHeaders(_request, env) {
  const allowedOrigin =
    env?.CORS_ORIGIN ||
    (typeof process !== "undefined" ? process.env?.CORS_ORIGIN : undefined);
  if (!allowedOrigin) return {};
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}

function jsonResponse(data, init, request, env) {
  const headers = new Headers(init?.headers || {});
  const cors = corsHeaders(request, env);
  for (const [k, v] of Object.entries(cors)) headers.set(k, v);
  if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify(data), { ...init, headers });
}

function textResponse(message, init, request, env) {
  const headers = new Headers(init?.headers || {});
  const cors = corsHeaders(request, env);
  for (const [k, v] of Object.entries(cors)) headers.set(k, v);
  return new Response(message, { ...init, headers });
}

async function enforceRateLimit(request, env) {
  const ip = getClientIp(request);
  const key = `rate:${ip}:${todayIsoDate()}`;
  const current = (await env.SCORES.get(key)) || "0";
  const count = Number.parseInt(current, 10) || 0;
  if (count >= 50) {
    return { ok: false, response: textResponse("Rate limit exceeded", { status: 429 }, request, env) };
  }
  const next = count + 1;
  await env.SCORES.put(key, String(next), { expirationTtl: 60 * 60 * 24 });
  return { ok: true };
}

export const onRequestOptions = async ({ request, env }) => {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
};

export const onRequestGet = async ({ request, env }) => {
  const url = new URL(request.url);
  const mode = url.searchParams.get("mode");
  if (!MODE_KEYS.has(mode)) return textResponse("Invalid mode", { status: 400 }, request, env);

  const scores = (await env.SCORES.get(kvKey(mode), { type: "json" })) || [];
  return jsonResponse(scores.slice(0, 10), { status: 200 }, request, env);
};

export const onRequestPost = async ({ request, env }) => {
  const rate = await enforceRateLimit(request, env);
  if (!rate.ok) return rate.response;

  let body;
  try {
    body = await request.json();
  } catch {
    return textResponse("Invalid JSON", { status: 400 }, request, env);
  }

  const { mode, difficulty, initials, score, total } = body || {};

  if (!MODE_KEYS.has(mode)) return textResponse("Invalid mode", { status: 400 }, request, env);
  if (!DIFF_KEYS.has(difficulty)) return textResponse("Invalid difficulty", { status: 400 }, request, env);
  if (!/^[A-Z]{3}$/.test(initials || "")) return textResponse("Invalid initials", { status: 400 }, request, env);
  if (!Number.isInteger(score) || !Number.isInteger(total) || total <= 0 || score < 0 || score > total) {
    return textResponse("Invalid score", { status: 400 }, request, env);
  }

  // Optional: only accept perfect scores
  // if (score !== total) return textResponse("Only perfect scores allowed", { status: 400 }, request, env);

  const entry = { initials, difficulty, score, total, ts: new Date().toISOString() };

  let scoresArr = (await env.SCORES.get(kvKey(mode), { type: "json" })) || [];
  scoresArr.push(entry);

  scoresArr.sort((a, b) => (b.score - a.score) || (b.total - a.total) || b.ts.localeCompare(a.ts));
  scoresArr = scoresArr.slice(0, 20);

  await env.SCORES.put(kvKey(mode), JSON.stringify(scoresArr));

  return jsonResponse({ ok: true, top10: scoresArr.slice(0, 10) }, { status: 201 }, request, env);
};
