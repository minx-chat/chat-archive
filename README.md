![Minx Chat Archive — Cabin Morning campaign artwork](public/brand/hero.webp)

# Chat Archive

Open a character chat export, put missing photos back into the conversation, and save a backup you can reopen offline. Chat Archive runs in your browser. Anyone can use it without a Minx account.

[Open Chat Archive](https://minx-chat.github.io/chat-archive/)

**Saving a Candy.ai chat?** Open the conversation in your desktop browser and use Candy Chat Saver to read its messages and available photos right in the extension. Download a ZIP to keep a backup you can reopen anytime. [Get the extension](https://minx-chat.github.io/chat-archive/candy-chat-saver/)

**Bring your conversation to Minx.** Get **100 free credits** after your first successful chat import, once per Minx account. [Read the Candy.ai export and import walkthrough](https://minx.chat/ai-girlfriend/save-candy-ai-chat)

### Open and repair a conversation

1. Choose **Open chat export** if you have one of the files listed below. If you copied text from Candy.ai or OurDream, choose the service by name, paste the conversation or open a plain text file, then check who said each message. You can also enter messages manually. [Try a fictional SillyTavern chat](tests/fixtures/upstream/sillytavern-1.19.1-solo.jsonl)
2. Click a missing-photo slot to attach a saved picture. If the export left no marker, use **Add photo here** on the message. You can replace pictures and leave gaps.
3. Save a **portable archive** and reopen it to check the result. The ZIP includes original inputs, your repaired timeline and pictures. It is unencrypted. Keep it somewhere private.

### Import to Minx

- In Candy Chat Saver, choose **Import to Minx**, pick what to bring, then choose **Review selection** and **Open directly in Minx**. Keep the extension tab open until the selection appears on Minx.
- In Chat Archive, or if the direct handoff is unavailable, choose **Save and open Minx**. On Minx, choose **Choose transfer file** and pick `selected-chat.minx.zip` from Downloads. To keep the selection for later, choose **Save Minx transfer only**.
- If you have an original export, choose **Open chat export** on Minx, then **Continue on Minx** to review what to bring. You only need to choose the file once. [Open an export on Minx](https://minx.chat/import)

When your selection is ready on Minx, choose **Continue to Minx confirmation** and review the AI age check and any import fee. Your chat stays on your device until you confirm with **Import and check**.

![A fictional conversation with a restored photo and its alternative reply](docs/repaired-conversation.png)

| Files | Support |
| --- | --- |
| SillyTavern solo chat JSONL | Tested with the 1.19.1 UI export, including alternate greetings and an omitted photo with a surviving reference. |
| Berry’s JanitorAI Downloader raw chat JSON | Experimental. Verified against the exporter’s documented code and original synthetic examples. |
| Candy.ai | Use Candy Chat Saver for messages and photos, or paste your conversation. The reader also opens TXT files saved by Turbo Stream Capture 1.9.2. [Candy.ai guide](docs/candy-ai.md) |
| OurDream | Paste a conversation or open a text file and review the speakers. The experimental reader also recognizes OurDream Chat Exporter 1.0 TXT. It preserves labeled paragraphs, including narration and inner dialogue. The exporter omits photos and participant names. [OurDream guide](docs/ourdream.md) |
| Character-card PNG | Optional profile metadata. Card instructions stay out of the transfer. |
| `.chatarchive.zip` and `.minx.zip` | Documented, versioned formats with integrity checks and [independent golden files](src/archive/fixtures/README.md). |

For an archive created from Candy.ai, OurDream or manually entered text, use Chat Archive 0.2.0 or later to reopen it. Earlier SillyTavern and Berry archives also open in this version.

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
npm run test:extension
```

The build also produces `dist-extension/` for **Load unpacked** and `dist/candy-chat-saver.zip` for distribution. To rebuild only the extension, run `npm run build:extension`.

GitHub Actions tests changes to `main` and publishes the viewer, installation guide, privacy policy and extension ZIP. The Store release workflow produces a versioned package for the first dashboard upload and supports updates after a publisher connects the live item. [Chrome Web Store release guide](docs/chrome-web-store-release.md) · [Listing and screenshots](store/listing.md)

Set `VITE_MINX_IMPORT_LIVE=true` for GitHub Pages after verifying that Minx accepts imports and awards the first-import credit bonus. This enables the live import handoff and offer on the public guide.

### Contribute

Each adapter reads user-supplied files without contacting the source website. An adapter contribution should identify the exporter and version, include a fictional export you can redistribute, and test exactly what happens to turns, alternate replies and attachment references. Please share a minimal fictional example when reporting an issue. [Reader examples](src/sources/fixtures/PROVENANCE.md) · [Portable schema](src/archive/schemas/chatarchive.v1.schema.json) · [Minx transfer schema](src/archive/schemas/minx-import.v1.schema.json)

Made by Minx.chat. The source code is available under the [MIT license](LICENSE). The campaign artwork, logo and bundled fonts have their own terms. [Brand credits](public/brand/README.md) · [Minx.chat](https://minx.chat)

