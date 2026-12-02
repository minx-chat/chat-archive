# Format v1 examples

These two redistributable examples contain an invented conversation between Eli and Mara and a drawing of one red pixel. The fixture author constructed the source records, manifests and image bytes for this repository. The JSONL resembles SillyTavern output. It was written by hand and does not constitute a capture from that application.

* **portable-v1.chatarchive.zip** contains the exact UTF-8 source with CRLF line endings. Its second turn has two variants. The active variant contains an inline map reference. The alternate has an unresolved photo. The archive includes a manual photo after the first turn, a replacement on the second turn, and one hidden turn. Both placed photos use the same PNG payload.
* **selected-v1.minx.zip** contains the reviewed conversation and one PNG with only IHDR, IDAT and IEND chunks. The first selected turn has dialogue and photo p1. The second turn has photo p2 and empty dialogue after removal of its inline markup. Both IDs refer to the same hash. The source filenames, media locator, alternate and hidden text remain private to the portable file.

Run `python src/archive/fixtures/generate.py` from the repository root to regenerate both archives and `SHA256SUMS`. The generator uses Python's standard library, constructs the PNG chunks directly, writes ZIP entries with fixed timestamps and stores entries without compression. Its manifests and ZIP generation are independent of the application's readers and writers.

Run `npm test -- src/archive/golden.test.ts` to verify the checksums, reopen the examples and compare the complete logical contents after saving them again. Each manifest corresponds to the 2020-12 JSON Schema in the sibling `schemas` directory. The readers also enforce cross-file hashes, photo positions and size budgets.
