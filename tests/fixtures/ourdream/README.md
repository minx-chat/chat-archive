# Ourdream AI Chat Exporter 1.0 writer fixture

The pinned extension wrote `ourdream_chat_export.txt` from a synthetic local conversation on December 2, 2026. This exercises its actual extraction and download code. Compatibility with a live OurDream account or its current page markup remains unverified. The manifest identifies the extension as **Ourdream AI Chat Exporter 1.0** at commit `ab828e5c5c12b25ec64fe237679ab43e16e37979`. [Pinned upstream manifest](https://github.com/generdio/ourdream-ai-chat-exporter/blob/ab828e5c5c12b25ec64fe237679ab43e16e37979/manifest.json)

The download contains 258 UTF-8 bytes. Its SHA-256 is `42977670a133ad3837d12d276d2d5b92961372f3abf2c806a2e900956b08bb41`. Five labeled blocks appear in source order, separated by blank lines. There is no trailing line break. [Unedited writer output](ourdream_chat_export.txt)

| Position | Export label | Source |
| --- | --- | --- |
| 1 | User | First paragraph of the first user message |
| 2 | Narrative | Italic paragraph about a pencil |
| 3 | Character | Spoken reply about the footpath |
| 4 | Inner Dialogue | Italic paragraph with the writer’s inner-dialogue prefix |
| 5 | User | Second user message mentioning a future photo |

The three middle blocks all belong to one character message in the synthetic page. The TXT loses these message boundaries and contains no names, timestamps, filenames, image references or bytes. The writer omits a second paragraph from the first user message and a separator from the character message. The photo mention is ordinary dialogue. [Original synthetic page](source.html) · [Upstream extraction code](https://github.com/generdio/ourdream-ai-chat-exporter/blob/ab828e5c5c12b25ec64fe237679ab43e16e37979/content.js)

## Reproduce the download

With this repository’s dependencies and Playwright Chromium available, run `node tests/fixtures/ourdream/capture.mjs` from its root. The capture used Node 22.22.0 and Playwright Chromium 159.0.8154.6. It downloads two source files from the pinned GitHub commit and checks both hashes before running them. The detached browser context stays offline. Playwright fulfills the synthetic page address locally so the extension’s hostname check sees its expected domain. A second local document supplies the popup controls and a minimal bridge for the extension APIs. Clicking the download button runs the upstream handler, and the harness saves its Blob unchanged. This procedure requires no extension installation, site visit or account. [Capture script](capture.mjs) · [Upstream popup writer](https://github.com/generdio/ourdream-ai-chat-exporter/blob/ab828e5c5c12b25ec64fe237679ab43e16e37979/popup.js)

The fictional dialogue, local HTML, capture harness and resulting text are original project fixtures and may be redistributed under this repository's MIT license. The capture downloads the upstream code separately under its own license. [Upstream GPL-3.0 license](https://github.com/generdio/ourdream-ai-chat-exporter/blob/ab828e5c5c12b25ec64fe237679ab43e16e37979/LICENSE)
