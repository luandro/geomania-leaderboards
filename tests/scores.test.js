import test from "node:test";
import assert from "node:assert/strict";
import { onRequestGet, onRequestPost } from "../functions/api/scores.js";

class MemoryKV {
  constructor() {
    this.store = new Map();
    this.expirations = new Map();
  }

  async get(key, options) {
    const value = this.store.get(key);
    if (value === undefined) return null;
    if (options && options.type === "json") return JSON.parse(value);
    return value;
  }

  async put(key, value, options) {
    this.store.set(key, value);
    this.expirations.set(key, options?.expirationTtl ?? null);
  }
}

function makeEnv(overrides = {}) {
  return {
    SCORES: new MemoryKV(),
    ...overrides,
  };
}

function makeRequest(method, url, body, headers = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return new Request(url, init);
}

async function readJson(response) {
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

function withFakeDate(iso, fn) {
  const RealDate = Date;
  global.Date = class extends RealDate {
    constructor(...args) {
      if (args.length) {
        super(...args);
      } else {
        super(iso);
      }
    }
    static now() {
      return new RealDate(iso).getTime();
    }
    static parse(str) {
      return RealDate.parse(str);
    }
    static UTC(...args) {
      return RealDate.UTC(...args);
    }
  };
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      global.Date = RealDate;
    });
}

function rateKeyFor(ip, date) {
  return `rate:${ip}:${date.toISOString().slice(0, 10)}`;
}

const baseUrl = "https://example.com/api/scores";

// --- Tests ---

test("GET rejects invalid mode", async () => {
  const env = makeEnv();
  const request = makeRequest("GET", `${baseUrl}?mode=bad`, undefined, {
    Origin: "https://frontend.example",
  });
  const response = await onRequestGet({ request, env });
  assert.equal(response.status, 400);
});

test("POST validates and stores entry", async () => {
  const env = makeEnv();
  const request = makeRequest(
    "POST",
    baseUrl,
    { mode: "flag_guess", difficulty: "easy", initials: "ABC", score: 8, total: 8 },
    { Origin: "https://frontend.example", "CF-Connecting-IP": "203.0.113.10" }
  );
  const response = await onRequestPost({ request, env });
  assert.equal(response.status, 201);
  const body = await readJson(response);
  assert.equal(body.ok, true);
  assert.equal(body.top10.length, 1);
  assert.ok(body.top10[0].ts);

  const stored = await env.SCORES.get("leaderboard:flag_guess", { type: "json" });
  assert.equal(stored.length, 1);
  assert.equal(stored[0].initials, "ABC");
});

test("POST enforces rate limit", async () => {
  const env = makeEnv();
  const ip = "198.51.100.20";
  const today = new Date();
  await env.SCORES.put(rateKeyFor(ip, today), "50", { expirationTtl: 86400 });

  const request = makeRequest(
    "POST",
    baseUrl,
    { mode: "flag_guess", difficulty: "easy", initials: "ABC", score: 8, total: 8 },
    { "CF-Connecting-IP": ip }
  );
  const response = await onRequestPost({ request, env });
  assert.equal(response.status, 429);
});

test("POST sorting uses score, total, ts", async () => {
  const env = makeEnv();
  const existing = [
    { initials: "AAA", difficulty: "easy", score: 5, total: 10, ts: "2025-01-01T00:00:00.000Z" },
    { initials: "BBB", difficulty: "easy", score: 5, total: 12, ts: "2025-01-02T00:00:00.000Z" },
    { initials: "CCC", difficulty: "easy", score: 6, total: 6, ts: "2025-01-01T00:00:00.000Z" },
    { initials: "DDD", difficulty: "easy", score: 5, total: 12, ts: "2025-01-03T00:00:00.000Z" }
  ];
  await env.SCORES.put("leaderboard:flag_guess", JSON.stringify(existing));

  await withFakeDate("2025-12-23T00:00:00.000Z", async () => {
    const request = makeRequest(
      "POST",
      baseUrl,
      { mode: "flag_guess", difficulty: "easy", initials: "NEW", score: 5, total: 12 },
      { "CF-Connecting-IP": "203.0.113.11" }
    );
    const response = await onRequestPost({ request, env });
    assert.equal(response.status, 201);
    const body = await readJson(response);
    const order = body.top10.map((item) => item.initials);
    assert.deepEqual(order, ["CCC", "NEW", "DDD", "BBB", "AAA"]);
  });
});

test("POST trims to top 20 and returns top 10", async () => {
  const env = makeEnv();
  const seeded = Array.from({ length: 20 }, (_, i) => ({
    initials: `T${String(i).padStart(2, "0")}`,
    difficulty: "easy",
    score: 10 - Math.floor(i / 2),
    total: 10,
    ts: `2025-01-${String(i + 1).padStart(2, "0")}T00:00:00.000Z`
  }));
  await env.SCORES.put("leaderboard:flag_guess", JSON.stringify(seeded));

  const request = makeRequest(
    "POST",
    baseUrl,
    { mode: "flag_guess", difficulty: "easy", initials: "TOP", score: 11, total: 11 },
    { "CF-Connecting-IP": "203.0.113.12" }
  );
  const response = await onRequestPost({ request, env });
  const body = await readJson(response);
  assert.equal(body.top10.length, 10);

  const stored = await env.SCORES.get("leaderboard:flag_guess", { type: "json" });
  assert.equal(stored.length, 20);
  assert.equal(stored[0].initials, "TOP");
});

test("CORS uses configured origin", async () => {
  const env = makeEnv({ CORS_ORIGIN: "https://game.example" });
  const request = makeRequest("GET", `${baseUrl}?mode=flag_guess`, undefined, {
    Origin: "https://frontend.example",
  });
  const response = await onRequestGet({ request, env });
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://game.example");
});

test("CORS headers omitted when origin not configured", async () => {
  const env = makeEnv();
  const request = makeRequest("GET", `${baseUrl}?mode=flag_guess`);
  const response = await onRequestGet({ request, env });
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
});
