# Chat source compatibility

| Source | Status | What has been checked |
| --- | --- | --- |
| SillyTavern 1.19.1 solo JSONL | Tested | An export from the installed application preserves both speaker names, file order, saved dialogue, dates, the selected swipe, its text alternative and a user-uploaded image reference. The transcript shows a missing-photo slot on the original user message. |
| SillyTavern additional features and older JSONL | Experimental preview | Synthetic examples cover legacy media fields, hidden turns, narrators, checkpoints, inline images, gallery alternatives and swipe-specific attachments. Group indicators and ambiguous speaker arrangements trigger review. |
| Berry JanitorAI raw JSON | Experimental preview | A synthetic example covers roles, chronological ordering, adjacent character turns and an inline image reference. No installed exporter release has been verified. |
| Candy.ai – Chat Export (Turbo Stream Capture) 1.9.2 TXT | Experimental preview | The pinned third-party writer ran offline on a fictional conversation. Its download identifies the character in the filename, preserves a reply with two paragraphs, and supplies one image reference plus one locked media label. |
| OurDream Chat Exporter 1.0 by generdio, TXT | Experimental preview | The pinned extension’s writer ran offline on three fictional messages. Its download preserves five labeled paragraphs in order, including narrative and inner dialogue. Speaker names and original message boundaries require review. |
| SillyTavern 1.19.1 optional PNG card | Tested | The exported PNG contains both `chara` and `ccv3`. Opening the card returns the reviewed name and description only. Card instructions, greetings and artwork add no dialogue or photo slots. Legacy card representations have synthetic coverage. |

**SillyTavern.** Open the conversation’s **Manage chat files** menu and choose **Export JSONL**. The 1.19.1 solo fixture starts with Fern Atlas asking about the garden plan. The saved reply is swipe 0 and the mint reply is swipe 1. Rowan’s next message has one reference to the uploaded sketch, `garden-map.png`. The image bytes remain outside the exported JSONL. Current solo and group headers can be identical, and a header does not identify the installed version. The reader checks the speaker and media evidence throughout the file before deciding whether the file matches the tested workflow. [Original 1.19.1 export](../../../tests/fixtures/upstream/sillytavern-1.19.1-solo.jsonl)

**Berry.** Choose **Download Chat Archive (.json)** in the extension. The synthetic example places Robin’s question first, followed by two replies from Fern. The last reply contains one inline picture marker. Native JanitorAI downloads, Markdown and EPUB have different formats. [Berry example](garden-berry.json)

**Candy.ai.** In Turbo Stream Capture, choose **Download .txt** and keep the original filename. The reader matches that filename with the writer’s speaker labels. An image reference becomes a slot for a local picture. The locked video label remains readable. The file omits media bytes and individual turn dates. If you renamed the file or copied the conversation yourself, use the copied-chat editor to review the names and messages. [Writer fixture and reproduction steps](../../../tests/fixtures/candy/README.md)

**OurDream.** In generdio’s extension, choose **Download Chat as File** and open the resulting TXT. The writer may omit user paragraphs and split one character reply across several labeled blocks. The file contains no participant names, timestamps or pictures. Identify the two speakers before creating a one-to-one transfer. [Writer fixture and reproduction steps](../../../tests/fixtures/ourdream/README.md)

The two TXT fixtures verify what those third-party writers produced from the supplied local pages. Live conversations on Candy.ai and OurDream remain unverified. Other plain-text layouts open in the copied-chat editor for speaker review.

**Optional character card.** In SillyTavern, select the character and choose **Export and Download → PNG**. The 1.19.1 companion returns Fern Atlas and the description “A fictional adult herb gardener who draws planting maps.” The export contains an additional private test instruction which is absent from the returned profile. [Capture procedure and fixture hashes](../../../tests/fixtures/upstream/README.md)

The synthetic SillyTavern example includes a hidden user message and two replies with different pictures. The active reply shows the three-circle design. Its alternate shows the square design. This fixture exercises reader behavior beyond the tested export. [Synthetic SillyTavern example](garden-sillytavern.jsonl)

The fixtures contain original fictional dialogue and image references and are distributed under MIT. The fixture manifest records the SillyTavern and Berry examples. The two TXT capture notes record each writer, fixture hash, source page and expected sequence. To extend a compatibility claim, contribute a permitted export from the named release and document the export steps, redactions and source timeline. [Fixture manifest](fixtures.json)
