# REST API v1

Base path `/api/v1`. All endpoints except `/auth/login` need `Authorization: Bearer <token>`. Tokens are created by logging in (below) or on the web page (*API tokens*). Errors are JSON `{"detail": "<code>"}`.

Until the default password is changed, every endpoint except `/me` and `/auth/change-password` returns `403 password_change_required`.

| Method | Path | Purpose |
|---|---|---|
| POST | `/auth/login` | `{username, password, device_name?}` returns `{token, user}` |
| POST | `/auth/logout` | revokes the token used for the request |
| POST | `/auth/change-password` | `{current_password, new_password}` |
| GET | `/me` | `{id, username, role, must_change_password}` |
| GET / PUT | `/settings` | per-user settings: `unused_days` (default 90), `auto_archive_unused`, `top_n` (default 10), `ai_auto_tag` (default false; tag new untagged bookmarks in the background when the server has AI on) |
| GET | `/sync?since=<rev>` | everything changed after `rev` that the user can see |
| POST | `/sync` | push changes and pull in one call (below) |
| GET | `/bookmarks` | server-side search: `q`, `tag`, `collection_id`, `status`, `limit` |

Managing users, tokens, server settings and backups is cookie-only (web UI, `/ui/*`) and not part of this API.

## Sync

`POST /sync` body:

```json
{
  "since": 0,
  "bookmarks":   [{"id": "uuid", "url": "https://…", "title": "", "description": "", "notes": "", "favicon": "",
                   "image": "", "collection_id": null, "status": "unread|reading|read|archived|dead", "tags": ["a"],
                   "starred": false, "pinned": false, "boards": ["board-id"],
                   "scope": "private|global", "created_at": 0, "updated_at": 0, "deleted": false}],
  "collections": [{"id": "uuid", "name": "", "parent_id": null, "scope": "private", "created_at": 0, "updated_at": 0, "deleted": false}],
  "boards":      [{"id": "uuid", "name": "", "emoji": "", "color": "#3b82f6", "scope": "private", "created_at": 0, "updated_at": 0, "deleted": false}],
  "usage":       [{"bookmark_id": "uuid", "opens": 2, "last_opened_at": 0}]
}
```

Timestamps are milliseconds since the epoch. Ids are client-generated (UUID).

Response: `{rev, bookmarks, collections, boards, usage, rejected}`. Store `rev` and send it as `since` next time.

- **Conflicts:** the record with the higher `updated_at` wins. A stale push is ignored and the server's version is returned.
- **Deletes** are tombstones (`deleted: true`) and are returned to other clients.
- **Usage** is sent as increments (`opens` is added to the server total; `last_opened_at` is a max). The response holds absolute totals (`open_count`).
- **Visibility:** a user sees their own records plus all `scope: "global"` records. Only admins can create global records; only the owner (or an admin, for global records) can edit. Refused changes are listed in `rejected` as `{type, id, reason}`.
- Tags are lowercased and de-duplicated by the server. Bookmarks in responses also carry `ai_tags`: the subset of `tags` the AI added (read-only, ignored when pushed; removing a tag removes it there too). Allowed URL schemes: http, https, ftp, file, edge, chrome.

## Naming

`collections` in this API is the **category tree** (`parent_id`, shown as "Categories" in the UI). `boards` are cross-cutting groups with an emoji and colour (shown as "Collections" in the UI); a bookmark lists the boards it belongs to in `boards`.

Only fields present in a pushed record are applied, so a client that does not know a field never overwrites it.

The web app uses the same engine through cookie-authenticated `GET/POST /ui/sync` (not for scripts; use the Bearer endpoints above).

Cookie-only: `GET /ui/extension.zip` downloads the browser extension (used by the web app's Settings).

## PWA

`GET /sw.js` (generated service worker, lists the web app files) and `GET /manifest.webmanifest`. Neither carries user data.

## Semantic search (cookie-only, web UI)

Needs an embeddings provider in the admin AI settings (`embed_provider` `openai|local`, `embed_model`; `semantic` in `/ui/ai-status`). `GET /ui/semantic?q=` returns `{hits: [{id, score}]}` over bookmarks you may see (409 `embeddings_not_configured`, 502 provider error code). `GET /ui/bookmarks/{id}/related` the same for similar bookmarks. `GET /ui/semantic/status` returns `{enabled, total, pending}`; `POST /ui/semantic/index` embeds the next batch of your own bookmarks and returns `{ok, done, pending}`.

## Shared collections (cookie-only, web UI)

`PUT /ui/boards/{id}/shares` `{shares: [{username, role: viewer|editor}]}` replaces the share list (owner only, max 20; 422 `unknown_user:<name>`). `DELETE /ui/boards/{id}/membership` leaves a collection shared with you. Boards in `/ui/sync` carry `my_role` (`owner|editor|viewer|global`), `shared_with` (owner) or `owner_name` (member); the pull carries `epoch`, which changes when access changes and tells the web app to reload. `/api/v1/sync` ignores shares.

## Feeds and rules (cookie-only, web UI)

`GET/POST /ui/feeds` (`{url, tags?, collection_id?}`, 422 with `not_a_feed`, `blocked_address`, `unreachable`, ...), `PATCH/DELETE /ui/feeds/{id}`, `POST /ui/feeds/{id}/refresh` (`{added}`). `GET/PUT /ui/rules` (`{rules: [{id, name?, enabled, field: domain|url|title|description|tag|any, op: contains|equals|starts_with, value, actions: [{type: add_tag|set_category|add_board|star|pin|set_status, value?}]}]}`), `POST /ui/rules/run` (`{changed}`).

## Preview images (cookie-only, web UI)

`POST /ui/bookmarks/{id}/preview` `{source: image|screenshot}` redoes one preview (`{ok, source, error}`; screenshot errors such as `service_unreachable`, `blocked_address` are not hidden). `GET/PUT /ui/screenshot-settings` and `POST /ui/screenshot-test` configure the screenshot service (admin). `/ui/prefs` carries `preview_source` and `screenshots_available`.

`GET /ui/bookmarks/{id}/preview` serves the cached preview image (404 if none). `GET /ui/previews/status` returns `{total, pending}`, `POST /ui/previews/backfill` fetches the next few missing previews (`{done, failed, pending}`), `POST /ui/previews/retry` resets failures. `GET/PUT /ui/prefs` also carries `auto_preview` (default on).

## Reader copies and highlights (cookie-only, web UI)

`POST /ui/bookmarks/{id}/archive` saves or refreshes the copy (`{ok, archived_at}` or `{ok:false, error}` with `blocked_address`, `unreachable`, `not_html`, `no_content`, `http_<code>`, ...), `GET` returns `{url, title, site, saved_at, blocks: [{t: h1|h2|h3|h4|p|li|quote|pre|img, x, src?}]}`, `DELETE` removes it. `archived_at` is read-only in sync. `GET/POST /ui/bookmarks/{id}/highlights` (`{text, note?}`), `PATCH/DELETE /ui/highlights/{id}`. `GET/PUT /ui/prefs` `{auto_archive}`.

`POST /ui/import-ai` `{text}` (max 12000 characters) returns `{bookmarks: [{url, title, tags, folder, description}]}` read by the AI provider (409 `ai_not_configured`, 429, 502 provider errors); the web app saves the result through normal sync.

`POST /ui/discover` `{focus?}` returns `{sites: [{title, url, reason}]}` from the AI provider (409 `ai_not_configured` / `no_bookmarks`, 429, 502 provider errors).

`GET /ui/settings-export` returns personal preferences (`auto_archive`, `auto_preview`, `ai_auto_tag`, `preview_source`, `smart_lists`, `rules`); `POST /ui/settings-import` accepts the same object (400 `invalid_settings`). No secrets.

## Notes and files (cookie-only, web UI)

Bookmarks have `kind`: `link` (default), `note`, `image` or `pdf`. Notes and files use a `sbm://note/<id>` or `sbm://file/<id>` URL. `PUT /ui/bookmarks/{id}/file?name=...` uploads the raw bytes for an already synced bookmark (415 `unsupported_file`, 413 `file_too_large` or `quota_exceeded`); `GET /ui/bookmarks/{id}/file` downloads it. `file_name`, `file_mime`, `file_size` are read-only in sync. `/api/v1/sync` (extension) returns links only.

## Search and smart lists (cookie-only, web UI)

`GET /ui/search?q=` returns `{ids}` of full-text matches (title, url, notes, tags, page text, summary) visible to the user. `GET/PUT /ui/smart-lists` read and replace the user's saved searches (`{lists: [{id, name, query}]}`, max 50). The filter language itself is evaluated in the web app, see the `?` help there.

## AI tagging and summaries (cookie-only, web UI)

`GET/PUT /ui/ai-settings` (admin; keys are write-only: omit to keep, `""` to remove), `POST /ui/ai-test` (admin), `GET /ui/ai-status`, `PUT /ui/ai-auto-tag` `{enabled}`, `POST /ui/ai/summarize` `{ids, clear?}` (needs the admin switch `summaries`; `summary` is read-only in sync), `POST /ui/ai/tag` `{ids: [up to 5]}` returns `{results: [{id, ok, ai_tags | error}]}`. Providers: `claude` (Anthropic Messages API), `openai` (OpenAI chat completions, key + model) or `local` (any OpenAI-compatible `/chat/completions` endpoint such as Ollama). Automatic tagging also runs after pushes through `/api/v1/sync` (extension) for users who enabled `ai_auto_tag`.

`GET /api/v1/bookmarks/{id}/preview` (Bearer) serves the cached preview image, 404 if none.
