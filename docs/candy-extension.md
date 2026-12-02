# Install Candy Chat Saver

This desktop browser extension from Minx.chat saves a Candy.ai conversation you can open, along with the photos it can read. Install it once in the browser you use for Candy.ai.

## Install once

1. Download the extension ZIP to your computer. [Download Candy Chat Saver](https://minx-chat.github.io/chat-archive/candy-chat-saver.zip)
2. Extract `candy-chat-saver.zip` into a folder you can leave in place. On Windows, right-click the ZIP and choose **Extract All**. On a Mac, double-click it in Finder.
3. Open a new browser tab. Type the address for your browser into the address bar and press Enter.

   | Desktop browser | Extensions page |
   | --- | --- |
   | Chrome | `chrome://extensions` |
   | Brave | `brave://extensions` |
   | Edge | `edge://extensions` |

4. Turn on **Developer mode** and click **Load unpacked**. In the folder picker, select the extracted folder that contains `manifest.json`. If you see another folder inside the one you extracted, open it and look for that file.
5. Check that **Candy Chat Saver** appears on your Extensions page. You can now open it from the Extensions menu next to the address bar. Keep the extracted folder where it is. [Chrome’s installation guide](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) · [Edge’s installation guide](https://learn.microsoft.com/en-us/microsoft-edge/extensions/getting-started/extension-sideloading#locally-installing-and-running-an-extension)

## Each time you save a chat

1. Open the conversation in Candy.ai. Scroll up to load the older messages you want, and let the photos appear.
2. Open **Candy Chat Saver** from the Extensions menu. If you want it to scroll for more history, check **Load older messages**. It scrolls for a limited time and may stop before the start of a long chat. Choose **Prepare archive** and keep both the new tab and the Candy.ai chat open.
3. Check the message, saved-photo and missing-photo counts in the new tab. If **Try missing photos again** appears, you can try to fill some gaps by allowing the extension to read images from Candy.ai’s photo server, `cdn.candy.ai`. You can also download the archive as it is.
4. Click **Download archive**. Your browser saves `candy-chat.chatarchive.zip`.
5. In Chat Archive, click **Open saved archive** and select `candy-chat.chatarchive.zip`. Keep this ZIP intact so the viewer can open it. [Open Chat Archive](https://minx-chat.github.io/chat-archive/)

Check the first and last messages against the chat. If an older message is missing, return to Candy.ai, load the earlier part of the conversation and save again. One archive can hold up to 5,000 messages and 1,000 photo positions, including missing photos. If the extension says the conversation is too large, try a shorter loaded section.

Locked or unreadable photos can appear as gaps. If you have a local copy, choose **Add photo** in the gap. To keep that repair, choose **Save archive**, then **Prepare download** and **Download archive**.

The extension prepares the file on your computer and contacts the photo host to read accessible images. The downloaded ZIP is unencrypted, so anyone you share it with can read the conversation and see the photos inside. For an existing text export or a chat you copied by hand, see the [Candy.ai guide](candy-ai.md).

We tested the extension on Kara Prescott’s public Candy.ai page. It found one greeting and left the separate profile picture out of the archive. We tested conversations containing photos with fictional messages and pictures. Private account layouts can differ. [Kara’s public page](https://candy.ai/ai-girlfriend/kara-prescott)
