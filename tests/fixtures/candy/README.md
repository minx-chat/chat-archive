# Candy.ai TXT fixture

This is a genuine download from the third-party **Candy.ai – Chat Export (Turbo Stream Capture)** userscript, version 1.9.2, revision 1937575. Its input is the fictional postcard conversation in `source.html`. The dialogue, character name, markup and reproduction script were authored for this repository and may be redistributed under its MIT license. The reserved `.invalid` image address is synthetic.

The capture covers the exporter's **Start capture** and **Download .txt** buttons on locally rendered message elements. These call `App.Capture.captureVisibleMessages`, `App.Parse.messageFromElement`, `App.Transcript.build` and `App.Export.downloadTranscript`. The browser ran offline in UTC with a fixed export time of November 8, 2026. The exporter created the filename using its own year-day-month convention. This validates the writer's output for the supplied markup. Live site rendering, history retrieval and paid media access are outside the fixture's scope.

## Reproduction

Download the [pinned userscript](https://update.sleazyfork.org/scripts/591803/1937575/Candyai%20-%20Chat%20Export%20%28Turbo%20Stream%20Capture%29.user.js) to a local file. Its SHA-256 is `20ea7a4ee5fa7377a7ae1a2dba022ec64d3441162ed530316ef141d572bf206d`. The [author’s source page](https://sleazyfork.org/en/scripts/591803-candy-ai-chat-export-turbo-stream-capture/code?version=1937575) identifies this version.

With this repository’s Playwright Chromium available, run the following from the repository root. The script verifies the writer checksum before executing it and blocks outgoing browser requests.

```sh
node tests/fixtures/candy/capture.mjs /path/to/pinned.user.js
```

Chromium 159.0.8154.6 produced `candy_chat__Juniper__start-2026-07-11__export-2026-08-11.txt` as 327 bytes of UTF-8 with LF separators and no trailing newline. Its SHA-256 is `3dc5789b6863c7cd0f995412308c455ad487db5e31c8af45084c7bd9917099f3`.

## Expected reading

1. You ask which postcard should go in the album.
2. Juniper replies in two paragraphs, followed by one image reference to `https://media.example.invalid/postcards/harbor.png`.
3. You ask about the workshop film.
4. Juniper's turn starts with `[Locked Video: 0:30: 12 tk]` and continues with the film description. The marker carries no media URL.

The TXT supplies speaker labels, paragraph breaks, one image reference and the locked offer text. Per-message timestamps, source message IDs and media bytes are absent.
