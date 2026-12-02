# Bring an OurDream conversation into Chat Archive

You can paste a conversation you copied yourself or open the TXT file produced by generdio’s third-party OurDream AI Chat Exporter 1.0. Each method opens the conversation locally for review.

## Copy a conversation yourself

1. Open your conversation in OurDream and locate the earliest message you want to keep.
2. Copy the messages in reading order. In Chat Archive, choose **OurDream** under **Bring a copied chat**. Enter the speaker names, then paste the messages. Include a speaker label for each change of speaker, such as `You:` and `Avery:`.
3. Compare the preview with your conversation, especially the first and last messages and any changes of speaker. Attach any local photo files to their corresponding messages.
4. Download the archive to keep a local copy. To continue a one-to-one conversation in Minx, review the participant names and confirm that it was one-to-one.

## Continue the chat on Minx

When account import is available, get **100 free credits** after your first successful chat import, once per Minx account. Choose **Import to Minx**, review the messages and photos you want to bring and save the Minx transfer. Minx shows any import fee before you choose **Import and check** to send your selection.

## Open a third-party exporter TXT

If you already have `ourdream_chat_export.txt`, select **Open chat export** in Chat Archive and choose the file.

Generdio distributes version 1.0 as an unpacked Chrome extension and provides installation instructions. If you use it, open your conversation, load the messages you want to keep, open the extension popup, and choose **Download Chat as File**. The exporter reads message elements currently loaded on the page. Check the saved file against the original chat before relying on it as a backup. [Exporter instructions](https://github.com/generdio/ourdream-ai-chat-exporter/blob/ab828e5c5c12b25ec64fe237679ab43e16e37979/README.md)

The reader preserves the order of the four labels in the file. It shows **User** and **Character** as the two speakers, and keeps **Narrative** and **Inner Dialogue** visible on the character’s paragraphs. The exporter keeps only the first paragraph of each user message, splits character replies into individual paragraphs, and omits some separator lines. A quoted label after a blank line can look like a change of speaker. The TXT contains no participant names, timestamps or photo files. [Exporter source](https://github.com/generdio/ourdream-ai-chat-exporter/blob/ab828e5c5c12b25ec64fe237679ab43e16e37979/content.js#L17-L47)

This reader is experimental. We tested a real download from version 1.0 on a fictional offline conversation. Whether the extension can read every message on the current OurDream site remains unverified. [Download used in the test](../tests/fixtures/ourdream/ourdream_chat_export.txt) · [How it was produced](../tests/fixtures/ourdream/README.md)

## OurDream account requests and character cards

To ask OurDream for your data, contact `trust@ourdream.ai` and specify the conversations and dates you want. Ask whether it can include speaker names, dates and media in a machine-readable copy. You can also open **Profile → Support & Feedback** to reach the help desk. [Privacy policy, section 5](https://ourdream.ai/terms/privacy-policy) · [Account settings](https://ourdream.ai/profile) · [Help desk](https://ourdream.ai/helpdesk)

As of December 2, 2026, we could verify neither a self-service transcript download nor the file format of an account-data response in OurDream’s public documentation. [OurDream Help Center](https://help.ourdream.ai/en) · [Product updates](https://ourdream.ai/updates)

OurDream’s **Character Card Importer** accepts PNG or JSON files containing character metadata. To restore messages, use a chat transcript. [Official character card importer](https://ourdream.ai/character-import)
