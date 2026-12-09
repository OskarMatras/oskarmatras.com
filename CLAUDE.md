# oskarmatras.com

Static personal site. No build step: what is in `main` is what is served.

## Deploying

- Hosting is Cloudflare Pages, connected to this repo. A push to `main` deploys in about a minute. There is no staging branch; small changes go straight to `main`.
- `functions/` holds Cloudflare Pages Functions (for example `/api/flights`). Secrets such as `SERPAPI_KEY` live in the Pages project settings, never in the repo.
- After a deploy, check the live page, not only the file: `https://oskarmatras.com/<path>`.

### Pushing from a Claude session

1. Try a normal `git push origin main` first. It works when the Claude GitHub App has access to this repo.
2. If the push is refused with "Claude doesn't have GitHub access", use the owner's PC instead of asking again:
   - The local clone is at `Desktop/Claude projects folder/oskarmatras.com` on the Windows laptop. Ask for that folder (and delete permission, which git needs for its lock files).
   - Copy only the changed files in, `git add` exactly those paths, and commit. The working tree often has the owner's own uncommitted work in other projects: never `git add -A`, never reset or stash.
   - The device shell has no GitHub credentials, so push with the Git GUI app on the PC (Repository > Open, then Push, `main` to `origin`, no force). It uses the login saved on the PC.

## Conventions

- Canonical project paths are capitalised (`/Projects/GuestBook/`); add lowercase and short redirects in `_redirects`.
- Each project gets a card in `Projects/index.html` with a preview image beside it in `Projects/`.
- Pages are bilingual through `i18n.js`: text carries `data-da` / `data-en` pairs, Danish in the markup. Self-contained apps may stay English-only.
- Shared look: navy `#0b2540`, cream `#faf6ee`, gold `#c99a4b`; Fraunces for headings, Inter for text, JetBrains Mono for small labels.
- Commit messages: one plain-language subject line saying what a visitor will notice.

## Projects/GuestBook

- `index.html` + `app.js`, MapLibre globe, data in `data/`.
- **Private guest data never enters this repo in plain text.** The source (`guests.json` and page photos) lives outside the repo. `node tools/guestbook/build.mjs <private-dir> <existing-key>` writes `data/public.json` (first names, town-level places) and the encrypted `data/vault.bin` and `data/p/*.bin`. Pass the existing key so the family's unlock link keeps working.
- Before committing, confirm no email address, phone number or street address appears in plain text under `Projects/GuestBook/`.
- Map tiles and the globe cannot be rendered in a cloud sandbox (the tile host is not reachable there). Check visual changes on the live page in the owner's browser.
