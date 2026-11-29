# Changelog

## 0.9.0 (unreleased)

Phase B4: semantic search and related bookmarks.

- Admin (Settings > AI provider): choose an **embeddings provider**, OpenAI (default model `text-embedding-3-small`) or a local OpenAI-compatible server such as Ollama (`nomic-embed-text` etc.). Claude has no embeddings API, so this is separate from the tagging provider.
- Spotlight (Ctrl/Cmd+K) gets a working **Semantic** mode that finds bookmarks by meaning, with a similarity percentage. The detail panel shows **Related** bookmarks.
- Settings > Semantic search indexes your bookmarks in batches (*Update index*); new bookmarks are indexed automatically for users with automatic AI on. Vectors live in SQLite (`embeddings` table, compared in Python: meant for libraries of up to some ten thousand bookmarks) and become stale when the text or the model changes.
- `GET /ui/semantic?q=`, `GET /ui/bookmarks/{id}/related`, `GET /ui/semantic/status`, `POST /ui/semantic/index`.

## 0.8.0 (unreleased)

Phase C4a: shared collections.

- Share one of your collections with other users by username (collection dialog > *Share with other users*): **viewers** see the bookmarks in it, **editors** can also put their own bookmarks into it. Everybody keeps ownership of their own bookmarks; others' bookmarks are read-only. Shared collections show as `Name (owner)` in the sidebar; use the edit icon to stop seeing one.
- Archive copies, files, highlights (private per user) and search work for shared bookmarks. The browser extension does not see shared collections.
- Removing access, removing a bookmark from a shared collection or deleting the collection makes the other users' web apps reload automatically (`epoch` in the sync pull).
- Fix: the web app showed Edit/Move on bookmarks of other users; they are now read-only.

## 0.7.0 (unreleased)

Phase C3: RSS feeds, rules and more importers.

- **RSS/Atom feeds** (Settings > RSS feeds): the server checks your feeds (default every 30 minutes, `SBM_FEED_INTERVAL_MIN`, 0 switches it off) and saves new items as unread bookmarks with the tags and category you choose. The first check takes the 10 newest items. Only public feeds are read (same SSRF protection as page fetching); feeds with a DTD are refused. New items also get a reader copy and AI tags when you turned those on.
- **Rules** (Settings > Rules): when a new bookmark (by hand, extension or feed) matches a website, address, title, description or tag condition, add tags, set a category, add to a collection, star, pin or set the status. Rules only add, run once at creation, and can be applied to existing bookmarks with one button.
- **Importers**: Pocket (HTML), Linkwarden, Omnivore, Karakeep and Raindrop (JSON) and CSV with `saved_at`-style dates, next to browser HTML and this app's own JSON. Dates, tags and collections are kept.

## 0.6.0 (unreleased)

Phase C2: reader copies and highlights.

- **Save readable copy** (detail panel): the server fetches the page (SSRF-safe), keeps the main text as a list of safe blocks (headings, paragraphs, lists, quotes, code, image links) in `data/archives/` and shows it in a **Reader view**. The page's own markup or scripts are never stored or shown. Images are linked, not copied; videos and full-page snapshots are not stored.
- The copy text is searchable (full-text) and is used by AI tagging and summaries. `has:copy` finds bookmarks with a copy.
- **Highlights**: select text in the Reader view and press *Highlight*; add a note or remove it. Highlights are private per user (also on global bookmarks).
- Settings: optionally save a copy of every new link automatically.

## 0.5.0 (unreleased)

Phase C1: notes, images and PDFs.

- New bookmark kinds next to links: **notes** (text, searchable), **images** (PNG, JPEG, GIF, WebP) and **PDFs**. Create them with *Note* and *File* in the library toolbar. Images show a thumbnail; files open in a new tab.
- Files live in `data/files/`. The type is checked from the file's own bytes (SVG is refused), limits: `SBM_MAX_UPLOAD_MB` (default 25) per file and `SBM_MAX_USER_MB` (default 2000) per user. Files are removed when the bookmark is deleted.
- `type:note|image|pdf|link` search filter. Notes and files are web-app only: the browser extension keeps seeing links only.
- The server now tells browsers to revalidate the web app files, so an update never runs stale JavaScript.
- Startup migration no longer fails when two processes add a column at the same moment.

## 0.4.0 (unreleased)

Phase B2: search language and smart lists.

- Search box understands `tag:`, `-tag:`, `is:fav|unread|archived|pinned|ai|untagged|dead`, `has:notes|summary|tags`, `cat:`, `board:`, `domain:`, `url:`, `after:`/`before:` (dates or `7d`, `2w`, `3m`, `1y`), `"phrases"`, `-word` and `or`. A `?` button next to the box lists them.
- Free words also search the saved page text on the server (`GET /ui/search`).
- Smart lists: save any search to the sidebar; it always shows what matches now, with a live count. Stored per user (`GET/PUT /ui/smart-lists`).
- `PUT /api/v1/settings` no longer drops web-only settings such as smart lists.

Phase B3: AI summaries.

- Optional (off by default, admin switch in Settings > AI provider): a 2 to 3 sentence summary per bookmark, shown in the detail panel (*Summarise with AI*, *Remove*) and searchable. New bookmarks get one automatically for users with automatic AI on.
- Summaries are server-managed: syncing clients cannot overwrite them. `bookmark.summary` is returned by sync; `POST /ui/ai/summarize`.
- Auto-AI now also runs for new bookmarks that already have tags (they only get a summary, never new tags).

## 0.3.0 (unreleased)

Phase B1: AI tagging.

- Settings (admin): choose Claude, OpenAI (GPT) or a local OpenAI-compatible server (Ollama), set model, key, text size, language and timeout, and test it. The account page links to it. Keys stay on the server and are never shown again.
- Tag with AI from the bookmark detail panel or in bulk; users can switch on automatic tagging of new bookmarks (also for bookmarks added from the extension).
- AI never touches your own tags: it only replaces tags it added before (`ai_tags`, outlined in the UI). Suggested tags are mapped onto your existing tags (`java-script` becomes `javascript`) and your existing tags are offered to the model.
- Server extracts page text (SSRF-protected) for the prompt; page text is treated as untrusted data.

## 0.2.0 (unreleased)

Phase A: web app.

- Web app at `/` (three-column library, cards/list, detail panel, Spotlight, bulk actions, drag and drop, import/export, 4 themes). The previous account page moved to `/account`.
- New bookmark fields: `starred`, `pinned`, `image`, status `reading`; new `boards` (shown as "collections" in the UI) that cut across categories.
- Cookie endpoints for the web app: `GET/POST /ui/sync`, `POST /ui/fetch-meta` (SSRF-protected page details).
- Sync only applies fields a client actually sent, so older clients never wipe new fields.
- Docker image published to `ghcr.io/jayvenco/smartbookmarkmanager` by GitHub Actions; Unraid template `unraid/smartbm-template.xml`.
- Settings: *Download extension* (`GET /ui/extension.zip`, login required) serves the packed extension.
- Additive database migration for existing installs; extension updated to keep the new fields.

## 0.1.0 (unreleased)

Phase 1 (MVP).

- Backend: FastAPI + SQLite (FTS5), users with roles, per-device API tokens, forced password change for the default `admin`/`admin`, optional self-registration, login throttling, CSRF and security headers.
- Sync: pull/push with a revision cursor, last-write-wins per record, tombstones, additive usage counters.
- Global bookmarks and categories (admin-published, read-only for other users).
- Web UI: login, password change, API tokens, user management, server settings.
- Unraid: self-contained installer (`unraid/paste-into-unraid.txt`) that builds the image on the server, plus a Docker tab template.
- Extension (MV3): quick-add popup with shortcut and context menu, manager page with search, categories, tags and sorting, options page with login, sync and one-time Edge bookmark import.
