# Save a Candy.ai conversation

## Copy a conversation you can open

1. Open your conversation on Candy.ai and copy the messages you want to keep. Include the speaker names when you can.
2. In Chat Archive, choose **Candy.ai** under **Bring a copied chat**. Paste the messages or choose a saved text file.
3. Choose **Preview messages**. Check where each message begins, its speaker, and its order. You can also enter the messages manually.
4. Open the reviewed conversation. Add photos you have on your device and choose **Save archive** to keep the conversation and photos together.

Candy’s help center recommends copying or saving important chats before deleting them. We could not verify a built-in chat export button or a native Candy.ai file format. [Candy.ai help on deleted conversations](https://everai.zendesk.com/hc/en-us/articles/59631283142041-Can-I-recover-accidentally-deleted-conversations)

## Open a Turbo Stream Capture text file

If you already have **Candy.ai – Chat Export (Turbo Stream Capture)** by Mike Harms, its **Download .txt** button saves the captured messages. Keep the default filename and choose **Open chat export** in Chat Archive. The filename starts with `candy_chat__` and includes both `__start-` and `__export-`. For renamed files, use **Bring a copied chat**. [Exporter v1.9.2 source](https://sleazyfork.org/en/scripts/591803-candy-ai-chat-export-turbo-stream-capture/code?version=1937575)

The experimental reader preserves file order and message paragraphs. Review the speaker labels, especially if someone quoted a line beginning with `You:` or the character’s name. The exporter uses the same separator for a new paragraph and a new message. Its TXT includes the messages it captured and omits individual timestamps and alternate replies. [Exporter v1.9.2 source](https://sleazyfork.org/en/scripts/591803-candy-ai-chat-export-turbo-stream-capture/code?version=1937575)

An exported image reference creates a missing-photo slot. Choose **Add photo** there to attach a local copy. Audio, video and locked offers are identified separately. No media files are retrieved from Candy.ai. We verified the actual v1.9.2 download against a fictional offline chat page. Compatibility with the current signed-in Candy.ai interface remains unverified. [Fixture and reproduction notes](../tests/fixtures/candy/README.md)

## Request a copy of your account data

Candy’s Privacy Notice describes how to request access to your personal data. Section 9.5 describes portability where the relevant conditions apply. Section 11 gives the contact address **support@candymail.ai**. The notice does not specify which chat records or media a response includes, or the file format. If you receive readable dialogue, you can use the copied-chat workflow above. [Candy.ai Privacy Notice](https://candy.ai/privacy-policy)
