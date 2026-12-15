# LivePad

Realtime shared text + code space. Dark theme, Firebase Firestore storage, no build step.

## Features
- **Access key** – "Create new space" generates a 16-char key (e.g. `K7QX-M2PD-9TWA-HE4R`). Anyone with the key (or the share link) joins the same space.
- **Realtime** – every edit syncs to all connected devices within ~½ second.
- **Text tab** – bold, italic, underline, strikethrough, headings, quote, bullet/numbered lists, divider, undo/redo, clear formatting. Enter = new paragraph, Shift+Enter = line break.
- **Code tab** – paste code, pick a language, press **Format code**:
  - JS/JSX, TS, JSON, HTML, CSS, SCSS, Markdown, YAML via Prettier
  - C++ and Java via clang-format (WebAssembly), Python via Ruff (WebAssembly); each is downloaded (~2.5 MB) the first time you format that language
  - if the WebAssembly formatter can't load, C++/Java get brace-based re-indenting and Python gets a whitespace tidy
  - other languages get a basic whitespace tidy Live syntax colors (highlight.js), line numbers, Tab indent, copy, clear.
- **Text size** – the **Aa** menu next to the tabs sets very small / small / normal / large / very large for both the text and the code. Remembered per device.
- **Full screen (view only)** – the expand icon next to **Aa** hides everything except the content. Nothing can be edited or switched, live sync keeps updating, and the minimize icon (top right) returns to normal.
- **24-hour auto-delete** – every text/code change resets a 24h timer. If nothing changes for 24h the space is deleted.

## Setup (≈5 minutes)

1. **Create a Firebase project** at https://console.firebase.google.com and add a **Web app**. Copy the config into `firebase-config.js`.
2. **Enable Firestore**: Build → Firestore Database → Create database (production mode).
3. **Publish the rules**: paste `firestore.rules` into Firestore → Rules → Publish (or `firebase deploy --only firestore:rules`).
4. **(Optional) Firestore TTL** – not required. The app deletes expired spaces itself whenever anyone opens it. If you want Google to also purge them in the background, create a TTL policy in the *Google Cloud* console (Firestore → Time to live): collection group `spaces`, field `expiresAt`, offset 0 seconds.
5. **Run it** – ES modules need http(s), not `file://`:
   - locally: `npx serve .` (or `python3 -m http.server 8080`) then open the URL
   - hosted: `firebase init hosting` → `firebase deploy --only hosting` (a `firebase.json` is included)

## How the 24h expiry works
Each space stores `expiresAt = last change + 24h`.
- **Security rules** refuse to read/update a space once `expiresAt` has passed, so expired data is inaccessible immediately.
- **Open clients** delete the space the moment the timer runs out.
- **Cleanup on app open**: each visit to LivePad deletes up to 25 expired spaces (rules allow listing only expired ones). Expired data is unreadable in the meantime, and only lingers in storage if nobody opens the app at all.
- **Firestore TTL** (optional) can additionally purge them in the background.

Merely opening or viewing a space does **not** extend it – only text/code changes do.

## Notes & limits
- Conflict handling is last-write-wins per field (Text and Code are separate fields), so two people typing in the *same* tab at the same instant may overwrite each other. Fine for notes/snippets; use a CRDT (Yjs) if you need Google-Docs-grade merging.
- The key *is* the security: use the long generated keys. Keys are unguessable and spaces can't be listed.
- Max ~300k characters each for text and code.
- Pasted text is inserted as plain text, and all synced HTML is sanitized before rendering.