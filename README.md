![Minx Chat Archive — Cabin Morning campaign artwork](public/brand/hero.webp)

# Chat Archive

Open a character chat export, put missing photos back into the conversation, and save a backup you can reopen offline. Chat Archive runs in your browser. Anyone can use it without a Minx account.

[Open Chat Archive](https://minx-chat.github.io/chat-archive/)

### Open and repair a conversation

1. Choose **Open chat export** and select a supported chat. To explore a fictional example, download the [sample SillyTavern chat](tests/fixtures/upstream/sillytavern-1.19.1-solo.jsonl).
2. Click a missing-photo slot to attach a saved picture. If the export left no marker, use the message menu to add a photo after that message. You can replace pictures and leave gaps.
3. Save a **portable archive** and reopen it to check the result. The ZIP includes original inputs, your repaired timeline and pictures. It is unencrypted. Keep it somewhere private.
4. To move a selection to Minx, review the exact messages, photos and continuity note, then save a separate Minx transfer. Account import is awaiting activation on Minx. A verified deployment can enable its first-party handoff link at build time with `VITE_MINX_IMPORT_LIVE=true`. The standalone viewer sends nothing to Minx.

![A fictional conversation with a restored photo and its alternative reply](docs/repaired-conversation.png)

| Files | Support |
| --- | --- |
| SillyTavern solo chat JSONL | Tested with the 1.19.1 UI export, including alternate greetings and an omitted photo with a surviving reference. |
| Berry’s JanitorAI Downloader raw chat JSON | Experimental. Verified against the exporter’s documented code and original synthetic examples. |
| Character-card PNG | Optional profile metadata. Card instructions stay out of the transfer. |
| `.chatarchive.zip` and `.minx.zip` | Documented, versioned formats with integrity checks and [independent golden files](src/archive/fixtures/README.md). |

### Run locally

Use Node.js 22.22 or newer.

```sh
npm ci
npm run dev
```

For the offline-capable release, run `npm run build` and `npm run preview`, open the local address and allow the application to finish loading before disconnecting. You can also serve the contents of `dist/` from a static HTTPS host or localhost. The offline cache contains only the app. Save your edits before closing the tab.

```sh
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

### Contribute

Each adapter reads user-supplied files without contacting the source website. An adapter contribution should identify the exporter and version, include a fictional export you can redistribute, and test exactly what happens to turns, alternate replies and attachment references. Please share a minimal fictional example when reporting an issue. [Reader examples](src/sources/fixtures/PROVENANCE.md) · [Portable schema](src/archive/schemas/chatarchive.v1.schema.json) · [Minx transfer schema](src/archive/schemas/minx-import.v1.schema.json)

Made by Minx.chat. The source code is available under the [MIT license](LICENSE). The campaign artwork, logo and bundled fonts have their own terms. [Brand credits](public/brand/README.md) · [Minx.chat](https://minx.chat)

