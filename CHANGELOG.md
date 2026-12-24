# Changelog

## 0.22.0

- **Notes** in the sidebar (web app): a split screen with note previews on the left, as a list or grid, and the chosen note on the right. Search, filter by category, write in place with automatic saving, pin and delete.
- Link a note to a category from the note itself (or create one there). The note then also shows up in that category next to its links, and stays readable on its own. Opening a note anywhere in the app now goes to this screen.
- Fix: with the sidebar hidden (also on narrow screens) the main area collapsed to nothing.

## 0.21.0

- Drag a category onto another category to make it a subcategory (web app sidebar and extension 0.5.2). Its own subcategories and bookmarks come along. Drop it on the **Categories** heading to move it back to the top level. A category cannot be dropped into its own subcategory.

## 0.20.1

- Larger title text on preview tiles (web app and extension 0.5.1).
- Hovering a tile shows the complete title when it was cut off. A very long one runs on below the tile; other tiles do not move. This also works on the very small tiles, which otherwise show only the preview.

## 0.20.0

- Extension 0.5.0: add bookmarks from the extension by typing or pasting a link. The manager / new tab page has a **+ New bookmark** button (or press `N`), and you can drop a link from another tab onto the page.
- The toolbar popup now has an editable **Address** field. On a new tab it starts empty, so you can paste a link instead of saving the new-tab page itself.

## 0.19.1

- Very small tiles (smallest card size, or any tile narrower than about 190 px) now show only the preview: the title and tags, the pin/star buttons and the footer are left out. The title stays available as a tooltip; click still opens the bookmark and the detail panel.

## 0.19.0

- View options (the gear next to the list/card toggle): **Hide bookmarks without a category and tag**. Bookmarks that are still unsorted disappear from every list and from the sidebar counts. A button above the list shows how many are hidden and brings them back with one click. The choice is remembered and included in the settings export.

## 0.18.2

- Fix: saving the AI provider could fail with "Could not save (request_failed)". An empty or out-of-range number field (timeout, characters sent) is now corrected before saving, and API keys up to 2000 characters are accepted (some OpenAI keys are long).
- When the server does reject a field, the message now names it (for example `timeout: Input should be greater than or equal to 5`).

## 0.18.1

- Settings: "Tag new bookmarks automatically" is now always visible. It is greyed out, with a reason, until the AI provider is complete, and it unlocks the moment you save a working provider (no need to reopen Settings).
- The AI provider form now reports what the server really stored after Save (provider and model) and says what is still missing, such as the API key, instead of a vague "AI is off".

## 0.18.0

- Import: besides browser HTML, JSON and CSV the importer now reads OPML, Markdown and plain text with links, and recognises the format from the content. You can also paste text.
- **Read with AI**: for any other format (a messy table, notes, an email, an odd export) the AI provider extracts the bookmarks, folders and tags. Large files are read in parts. Only addresses that really occur in the text are kept; you see the count before importing. `POST /ui/import-ai`.
- Export: HTML (Netscape format, opens in every browser), CSV, JSON and Markdown, from Settings or the import dialog.

## 0.17.6

- Extension 0.4.2: a ☰ button in the manager / new tab header hides the left menu so only the tiles remain. The choice is remembered. (The web app already has this button, top left.)

## 0.17.5

- Card footer (date, open, edit, move, delete) is more compact: less space above and below the text.

## 0.17.4

- Cards with a preview image no longer show the small favicon/letter badge in the middle of the image. Cards without a preview still show the coloured tile.

## 0.17.3

- Card layout: the favicon, domain/URL and the separate title and tag rows are gone. The name sits on the preview image (bottom, on a dark fade) together with the tags, and pin/star are in the top-right corner of the image. The list layout is unchanged.

## 0.17.2

- AI settings: the Claude and OpenAI model fields are now dropdowns with recent models (Claude Haiku/Sonnet/Opus 5.5 and Fable 5.2; GPT-5, GPT-5 mini/nano, GPT-4.1, GPT-4.1 mini, GPT-4o, GPT-4o mini). "Other…" still accepts any model id.

## 0.17.1

- Create categories on the fly: the Category field in the new/edit bookmark, upload and move dialogs ends with "+ New category…". Type a name and it is created when you save. The extension's edit dialog (0.4.1) has the same option; the quick-add popup already had it.

## 0.17.0

- Extension 0.4.0: the manager / new tab page is now a speed-dial grid of square tiles (picture on top, name below, outline colour per category). The toolbar switch goes back to the card view. Tiles show the server's preview image when there is one, otherwise the favicon or a letter.
- New `GET /api/v1/bookmarks/{id}/preview` (Bearer): the extension fetches cached preview images from the server, keeps them in Cache Storage and drops them when they are gone.

## 0.16.0

- Fix: "New bookmark" and "Note" did nothing when the app is opened over plain http on a LAN address. The browser only offers `crypto.randomUUID()` on HTTPS/localhost; the app now makes its own ids.
- Settings > Text: choose the font and the text size (default 13 px). Tag size is adjustable too (default 50%, with the text). All of it is part of the exported settings.
- Compacter text: tighter line spacing and card spacing; the card preview is half as tall.
- Drag a link or address (from the address bar or another page) onto the library to start a new bookmark with that URL.
- New **Discover** button: an AI provider suggests websites based on your tags, favourite domains and recent titles (optionally focused on a topic). `POST /ui/discover`.

## 0.15.0

- View options (toolbar) has a new switch "Colour outline per category": every category gets its own outline colour on the cards. Off by default; it is part of the exported settings.

## 0.14.2

- Extension 0.3.2: the manager / new tab page shows bookmarks as a grid of almost square cards, like the web app, with the page image (or a coloured tile with the favicon) on top. Every category gets its own outline colour; uncategorized bookmarks keep a neutral outline.

## 0.14.1

- Extension 0.3.1: choose the auto-sync interval in the extension options (off, 5, 15, 30 or 60 minutes; default stays 5). The web app already refreshes itself every 30 seconds.

## 0.14.0

- Fix: the Open icon and double-click on a note did nothing visible (they only selected it). They now open the note in the editor.
- Settings > "Move settings to another browser or server": export your theme, view options (layout, card size, spacing), smart lists, rules and preferences to a JSON file and import it in another browser or on another server. No bookmarks, keys or passwords are included.

## 0.13.1

- Fix: the text "null" appeared in the top-left corner of preview blocks.
- Preview blocks are almost square (25:23) and cards have less rounded corners (6 px).
- The description is no longer shown on the card: it appears over the preview when you hover the card (list layout and notes are unchanged).

## 0.13.0

Card layout options.

- Preview blocks are less wide and more square (4:3 instead of a wide strip).
- **View options** button next to the grid/list switch: *Card size* (5 steps) and *Spacing* between cards (5 steps), remembered per browser, with a Reset button.
- The **list layout** (the second button next to the options) now shows a small preview thumbnail at the start of every row.

## 0.12.0

Screenshots as preview, or the favicon.

- **Choose the preview per user** (Settings > Preview images): page image (og:image), **screenshot of the page**, or **favicon only** (nothing is downloaded; the card shows the favicon on a coloured tile). A screenshot falls back to the page image when the screenshot service is down.
- Screenshots come from a separate **screenshot service** that the admin sets in Settings (or with `SBM_SCREENSHOT_URL`), so the server image stays small. Supported: a Browserless-style base URL (`POST <base>/screenshot`, for example `http://<unraid-ip>:3000`) or a template with `{url}` that returns an image. The server only passes public page addresses to the service (private/LAN addresses are refused).
- Detail panel: **Take screenshot** and **Refresh page image** per bookmark; the preview there now comes from the server cache instead of hotlinking the site. A failed redo keeps the old preview.
- `POST /ui/bookmarks/{id}/preview {source}`, `GET/PUT /ui/screenshot-settings` and `POST /ui/screenshot-test` (admin), `preview_source` and `screenshots_available` in `/ui/prefs`.

## 0.11.0

Cards with preview images (inspired by the look of Linkwarden's link cards; no code copied).

- Grid cards now start with a large **preview image**, a favicon badge on top of it, small icons for "readable copy saved", PDF and global, and a coloured tile with the favicon when a page has no image. The list layout stays compact.
- The server downloads each page's preview image once (SSRF-safe, PNG/JPEG/GIF/WebP only, max 2 MB) and serves it from `data/previews/`, so cards never hotlink other sites and previews survive link rot. New bookmarks (also from the extension) get one automatically; switch it off per user in Settings > Preview images or for the whole server with `SBM_AUTO_PREVIEW=0`.
- Settings > Preview images: *Fetch preview images* fills in existing bookmarks in batches, *Retry failed ones* tries failures again.
- `GET /ui/bookmarks/{id}/preview`, `GET /ui/previews/status`, `POST /ui/previews/backfill`, `POST /ui/previews/retry`; `preview_at` is read-only in sync (`-1` = tried and failed).

## 0.10.2

- Extension 0.3.0: a new tab now opens your bookmark overview (the extension's manager page, which also works offline). Edge asks once whether to keep this change. To get the normal new tab back, remove or disable the extension at `edge://extensions`, or remove the `chrome_url_overrides` line from `extension/manifest.json` before loading it.

## 0.10.1

- Fix: the extension could not connect (`csrf_blocked`) when the same browser was also logged in to the web app. The CSRF check now applies only to the cookie-based `/ui/*` endpoints; `/api/v1/*` uses Bearer tokens only.

## 0.10.0 (unreleased)

- New logo (bookmark with a spark): browser tab icon, PWA/home-screen icons (192, 512, apple-touch), extension toolbar icons and the README header. `scripts/make-logo-pngs.py` regenerates all PNGs from the logo geometry.

Phase C4b: installable app and offline copy.

- The web app is a **PWA**: manifest plus a service worker (`/sw.js`, generated by the server) that caches the app files and serves them network-first, so updates always win when online. Browsers only allow this over **HTTPS or localhost**; over plain `http://<ip>:7774` the app still works, just without install or offline start.
- **Offline copy** (Settings > Offline, off by default): keeps a snapshot of your library on this device (IndexedDB) and the newest 150 reader copies (Cache Storage). When the server cannot be reached the app opens that copy read-only. Logging out or switching it off removes the copy.
- Not tested in this build: the service worker in a real browser over HTTPS (the development browser pane refuses service workers); the offline snapshot path was tested by simulating an unreachable server.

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
