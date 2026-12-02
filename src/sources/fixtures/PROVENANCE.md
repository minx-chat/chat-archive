# Chat source compatibility

| Source | Status | What has been checked |
| --- | --- | --- |
| SillyTavern 1.19.1 solo JSONL | Tested | An export from the installed application preserves both speaker names, file order, saved dialogue, dates, the selected swipe, its text alternative and a user-uploaded image reference. The transcript shows a missing-photo slot on the original user message. |
| SillyTavern additional features and older JSONL | Experimental preview | Synthetic examples cover legacy media fields, hidden turns, narrators, checkpoints, inline images, gallery alternatives and swipe-specific attachments. Group indicators and ambiguous speaker arrangements trigger review. |
| Berry JanitorAI raw JSON | Experimental preview | A synthetic example covers roles, chronological ordering, adjacent character turns and an inline image reference. No installed exporter release has been verified. |
| SillyTavern 1.19.1 optional PNG card | Tested | The exported PNG contains both `chara` and `ccv3`. Opening the card returns the reviewed name and description only. Card instructions, greetings and artwork add no dialogue or photo slots. Legacy card representations have synthetic coverage. |

**SillyTavern.** Open the conversation’s **Manage chat files** menu and choose **Export JSONL**. The 1.19.1 solo fixture starts with Fern Atlas asking about the garden plan. The saved reply is swipe 0 and the mint reply is swipe 1. Rowan’s next message has one reference to the uploaded sketch, `garden-map.png`. The image bytes remain outside the exported JSONL. Current solo and group headers can be identical, and a header does not identify the installed version. The reader checks the speaker and media evidence throughout the file before deciding whether the file matches the tested workflow. [Original 1.19.1 export](../../../tests/fixtures/upstream/sillytavern-1.19.1-solo.jsonl)

**Berry.** Choose **Download Chat Archive (.json)** in the extension. The synthetic example places Robin’s question first, followed by two replies from Fern. The last reply contains one inline picture marker. Native JanitorAI downloads, Markdown and EPUB have different formats. [Berry example](garden-berry.json)

**Optional character card.** In SillyTavern, select the character and choose **Export and Download → PNG**. The 1.19.1 companion returns Fern Atlas and the description “A fictional adult herb gardener who draws planting maps.” The export contains an additional private test instruction which is absent from the returned profile. [Capture procedure and fixture hashes](../../../tests/fixtures/upstream/README.md)

The synthetic SillyTavern example includes a hidden user message and two replies with different pictures. The active reply shows the three-circle design. Its alternate shows the square design. This fixture exercises reader behavior beyond the tested export. [Synthetic SillyTavern example](garden-sillytavern.jsonl)

The fixtures contain original fictional dialogue and image references and are distributed under MIT. The manifest records the SHA-256 of each local file, its origin and expected output counts. To extend a compatibility claim, contribute a permitted export from the named release and document the export steps, redactions and source timeline. [Fixture manifest](fixtures.json)
