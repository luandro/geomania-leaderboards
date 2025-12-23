# Geomania Leaderboards

Cloudflare Pages Functions + Workers KV leaderboard API (no D1).

## Stack

- Cloudflare Pages (static) + Pages Functions (serverless)
- Workers KV for leaderboard storage
- No D1 (KV only)

## Project structure

```
functions/
  api/
    scores.js
wrangler.toml
README.md
```

## KV namespace

Create the KV namespace and paste the ID into `wrangler.toml`:

```bash
npx wrangler kv namespace create "SCORES"
# copy ID into wrangler.toml
```

## Environment variables

Copy the example file and set your values:

```bash
cp .env.example .env
```

- `CORS_ORIGIN` (optional): set a fixed allowed origin. If unset or empty, no CORS headers are added.

For Cloudflare Pages production, set the same variable in the Pages project:

- Dashboard: Pages → your project → Settings → Environment variables
- CLI (secret):

```bash
npx wrangler pages secret put CORS_ORIGIN --project-name=geomania-leaderboards
```

## Wrangler configuration

`wrangler.toml`:

```toml
name = "geomania-leaderboards"
compatibility_date = "2025-12-23"
pages_build_output_dir = "."

[[kv_namespaces]]
binding = "SCORES"
id = "REPLACE_WITH_KV_NAMESPACE_ID"
```

## Deploy

If the Pages project does not exist yet:

```bash
npx wrangler pages project create geomania-leaderboards --production-branch=main
```

Deploy the site + functions:

```bash
npx wrangler pages deploy . --project-name=geomania-leaderboards
```

Endpoint:

```
https://<project>.pages.dev/api/scores?mode=flag_guess
```

## Tests

```bash
npm test
```

## API

Modes (one KV key per mode):

- `leaderboard:flag_guess`
- `leaderboard:capital_guess`
- `leaderboard:population_compare`

### GET /api/scores?mode=flag_guess

Returns top 10 scores for the mode.

### POST /api/scores

Body:

```json
{
  "mode": "flag_guess",
  "difficulty": "easy",
  "initials": "ABC",
  "score": 8,
  "total": 8
}
```

Validation:

- mode in `flag_guess | capital_guess | population_compare`
- difficulty in `easy | medium | hard | super_hard | god_mode`
- initials match `/^[A-Z]{3}$/`
- score/total integers; `total > 0`; `score >= 0`; `score <= total`

Server-side fields:

- `ts` is set to `new Date().toISOString()` on the server

Response:

- `201` with `{ ok: true, top10: [...] }`

Ranking:

- score desc
- total desc
- ts desc

Storage:

- per-mode KV key (`leaderboard:<mode>`)
- keep top 20 stored, return top 10

Rate limit (POST only):

- 50 requests per IP per day
- key format: `rate:<ip>:<yyyy-mm-dd>`
- IP is derived from `CF-Connecting-IP` (falls back to `x-forwarded-for`)

Optional hardening (toggle in `functions/api/scores.js`):

- only accept perfect scores (`score === total`)
- add custom spam filters (e.g., repeated initials)

### CORS

If the frontend is on a different origin, set a fixed allowlist origin in the Pages environment (or `.env` for local tooling):

```
CORS_ORIGIN=https://your-frontend.example
```

If unset or empty, the function does not add CORS headers.

### Errors

Common responses:

- `400` for invalid mode/difficulty/initials/score or invalid JSON
- `429` when rate limit is exceeded
