# Little Deen Quran API

A Cloudflare Worker that gives the Little Deen apps read-only access to Quran content from the
[Quran Foundation](https://api-docs.quran.foundation/) Content API (Production). The Worker holds the
OAuth client credentials, so web and mobile clients never see them.

- Worker name: `little-deen-quran-api`
- SDK: [`@quranjs/api`](https://www.npmjs.com/package/@quranjs/api) 4.2.0, `@quranjs/api/server` entry, `createServerClient` with `contentScopeMode: "granular"`. The SDK acquires and caches OAuth tokens. This project adds no token management of its own.
- No database, KV, R2, D1 or other paid services.

## Project structure

```
src/
  index.ts          Entry point: routing, method checks, CORS, error handling
  routes.ts         The seven route handlers
  validation.ts     Path and query parameter validation
  quran-client.ts   SDK client factory and the single 401 retry
  errors.ts         Safe error model and upstream error mapping
  http.ts           JSON responses, CORS, security headers, size limit
test/
  helpers.ts        Upstream mock (OAuth + Content API) and fixtures
  routes.spec.ts    Routes, validation, Juz Amma
  errors.spec.ts    Auth failures, 401/403/429/5xx, missing credentials, secret exposure
  http.spec.ts      Methods, CORS, headers
  cors.spec.ts      CORS: preflight, JSON, audio and error responses, allowed origins
  live/quran.live.ts  Live integration test against Production (separate config)
wrangler.jsonc      Worker config (name, ALLOWED_ORIGINS var)
.dev.vars.example   Template for local secrets
```

## Dependencies

- Runtime: `@quranjs/api`
- Dev: `wrangler`, `typescript`, `vitest`, `@cloudflare/vitest-plugin`, `@types/node`

```
npm install
```

## Local development

1. Copy `.dev.vars.example` to `.dev.vars` and fill in `QF_CLIENT_ID` and `QF_CLIENT_SECRET`.
   `.dev.vars` is git-ignored. Never commit it.
2. Web pages on `http://localhost:8081` and `http://127.0.0.1:8081` (Expo web) are always allowed. To test from another origin, set `ALLOWED_ORIGINS` in `.dev.vars`.
3. Run `npm run dev` and open `http://127.0.0.1:8787/api/quran/chapters`.

Production secrets are set with `npx wrangler secret put QF_CLIENT_ID` and `npx wrangler secret put QF_CLIENT_SECRET`.

## Configuration

| Name | Kind | Purpose |
|------|------|---------|
| `QF_CLIENT_ID` | secret | Quran Foundation client id |
| `QF_CLIENT_SECRET` | secret | Quran Foundation client secret |
| `ALLOWED_ORIGINS` | var in `wrangler.jsonc` | Extra browser origins allowed by CORS, comma-separated. Put the production web domain here. `http://localhost:8081` and `http://127.0.0.1:8081` are always allowed, and `*` is ignored. |

CORS is not authentication. Requests from other origins and requests with no `Origin` header (native
apps, curl) still receive data. Disallowed origins just get no `Access-Control-Allow-Origin`, so browsers
will not expose the response to their pages. Every response (JSON, errors, preflights) is given its CORS
headers in one place, `handleRequest` in `src/index.ts`, with `Vary: Origin` always set because responses are
cacheable. The Worker never sends `Access-Control-Allow-Credentials` and never replies with `*`. Audio
endpoints return JSON with the recording address; the audio files themselves are served by Quran Foundation.

## API

All routes are `GET` only. `OPTIONS` answers CORS preflights. Other methods return `405`.
Every success response has this shape:

```json
{ "data": {}, "pagination": {}, "meta": { "attribution": "Quran data provided by Quran Foundation." } }
```

`pagination` appears only on the verses route. Field names are the SDK's camelCase versions of the
Quran Foundation fields. Quranic Arabic and translation text are passed through exactly as returned.
Translation text can contain provider markup such as `<sup foot_note=320204>1</sup>`.

Every route accepts an optional `language` (2-3 lowercase letters, default `en`) for localized names.
Unknown or repeated query parameters return `400`.

### `GET /api/quran/chapters`

All 114 chapters.

```json
{ "data": [ { "id": 112, "nameSimple": "Al-Ikhlas", "nameArabic": "...", "versesCount": 4, "revelationPlace": "makkah", "translatedName": { "languageName": "english", "name": "Sincerity" } } ] }
```

### `GET /api/quran/juz/30`

The 37 Surahs of Juz Amma (78 to 114). If the provider returns anything other than exactly 37, the
Worker returns `502` instead of a partial list.

```json
{ "data": { "juzNumber": 30, "chapters": [ { "id": 78 }, "...", { "id": 114 } ] } }
```

### `GET /api/quran/chapters/:id/verses`

`:id` is an integer from 1 to 114.

| Query | Default | Notes |
|-------|---------|-------|
| `translations` | none | Comma-separated translation ids, at most 5, for example `20,85`. Unknown ids return `400`. |
| `words` | `false` | `true` adds word-by-word data to each verse. |
| `page` | `1` | 1 to 1000 |
| `perPage` | `50` | 1 to 50 |

Verses include `textUthmani`. `translationEditions` lists the id, name, translator (`authorName`), slug and
language of each requested translation.

`missingTranslations` lists verses where Quran Foundation has no text for a requested edition (for example
Kannada `771` on `78:2`). The Worker never substitutes another edition for a gap. If an edition is missing for
every verse in the response, the Worker returns `502 translation_unavailable`.

```json
{
  "data": {
    "chapterId": 112,
    "verses": [ { "verseKey": "112:1", "textUthmani": "...", "translations": [ { "resourceId": 20, "text": "..." } ] } ],
    "translationEditions": [ { "id": 20, "name": "...", "authorName": "...", "slug": "...", "languageName": "english" } ],
    "missingTranslations": []
  },
  "pagination": { "perPage": 50, "currentPage": 1, "nextPage": null, "totalPages": 1, "totalRecords": 4 }
}
```

### `GET /api/quran/translations`

Available translation resources (`id`, `name`, `authorName`, `slug`, `languageName`).

### `GET /api/quran/reciters`

Two lists, because Quran Foundation uses different ids for each kind of audio:

- `recitations`: ids for verse audio (`/verses/:key/audio`)
- `chapterReciters`: ids for chapter audio (`/chapters/:id/audio`)

### `GET /api/quran/chapters/:id/audio`

| Query | Default | Notes |
|-------|---------|-------|
| `reciter` | `7` | A `chapterReciters` id. Unknown ids return `404`. |

```json
{ "data": { "chapterId": 112, "reciter": { "id": 7, "name": "..." }, "audio": { "id": 1133, "chapterId": 112, "format": "mp3", "fileSize": 356480, "audioUrl": "https://download.quranicaudio.com/..." } } }
```

### `GET /api/quran/verses/:key/audio`

`:key` is `chapter:verse`, such as `112:1` (`112%3A1` also works).

| Query | Default | Notes |
|-------|---------|-------|
| `reciter` | `7` | A `recitations` id. Unknown ids return `404`. |

```json
{ "data": { "verseKey": "112:1", "reciter": { "id": 7, "reciterName": "..." }, "audio": { "verseKey": "112:1", "audioUrl": "https://verses.quran.com/Alafasy/mp3/112001.mp3" } } }
```

Audio is returned as URLs on Quran Foundation hosts. The Worker never downloads or rehosts audio.

### Errors

```json
{ "error": { "code": "invalid_chapter_id", "message": "Surah id must be an integer from 1 to 114." } }
```

| Status | Codes |
|--------|-------|
| 400 | `invalid_chapter_id`, `invalid_verse_key`, `invalid_translations`, `unknown_translation`, `invalid_reciter`, `invalid_language`, `invalid_page`, `invalid_perPage`, `invalid_words`, `unknown_query_parameter`, `duplicate_query_parameter`, `invalid_request` |
| 404 | `not_found`, `reciter_not_found` |
| 405 | `method_not_allowed` |
| 414 | `uri_too_long` |
| 429 | `rate_limited` (forwards a numeric `Retry-After` when the provider sends one) |
| 500 | `server_misconfigured` (credentials missing) |
| 502 | `upstream_auth_failed`, `upstream_forbidden`, `upstream_error`, `upstream_unavailable`, `response_too_large` |

A 401 from Quran Foundation triggers one retry with a fresh token. A second 401 returns `502 upstream_auth_failed`.

## Testing

```
npm test            # 92 mocked tests (Workers runtime); no network, no credentials
npm run test:live   # live integration tests against Production; needs .dev.vars
npm run typecheck   # tsc for src
```

The mocked tests stub `fetch` for both the OAuth and Content hosts, so they exercise the real SDK. A passing
`npm test` says nothing about the live service. Only `npm run test:live` does.

## Deployment

```
npx wrangler secret put QF_CLIENT_ID
npx wrangler secret put QF_CLIENT_SECRET
# set ALLOWED_ORIGINS in wrangler.jsonc to the web app origin(s)
npx wrangler deploy
```

After changing bindings or vars, run `npx wrangler types`.

## Security and content precautions

- Credentials come only from Worker bindings. Responses and logs never contain secrets, tokens, authorization headers, upstream error bodies or stack traces. Logs record only the route, error name and upstream status.
- All path and query parameters are validated against strict patterns. There is no URL proxy: the Worker only calls fixed Quran Foundation SDK methods.
- Limits: URLs up to 2048 characters, at most 5 translations, `perPage` up to 50, `page` up to 1000, responses up to 2 MB.
- There is no per-client rate limiting. Add a Cloudflare rate limiting rule if abuse becomes a concern.
- Quran Foundation terms: content is cached for at most 5 minutes (`Cache-Control: public, max-age=300`), well inside the 1-week limit. The Worker stores nothing. Show "Quran data provided by Quran Foundation." in the apps, and credit the translator and reciter, which the responses include. Do not train AI models on this content, and do not redistribute it as a dataset or API.
