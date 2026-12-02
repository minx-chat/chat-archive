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

1. Open the conversation in Candy.ai. Scroll up to load the older messages you want, and let the photos appear. To keep the words from a voice note, expand its transcript before saving.
2. Open **Candy Chat Saver** from the Extensions menu. If you want it to scroll for more history, check **Load older messages**. It scrolls for a limited time and may stop before the start of a long chat. Choose **Prepare archive** and keep both the new tab and the Candy.ai chat open.
3. Check the message and photo counts. If photos are missing, click **Try missing photos again** and allow the Candy.ai photo server named in the prompt. You can also download the archive with the gaps.
4. Choose **Open Chat Archive** to read the conversation in the extension. If you want a backup first, choose **Download archive** to save `candy-chat.chatarchive.zip`.
5. To read a ZIP you saved earlier, open the browser viewer, choose **Open saved archive** and select the ZIP. [Open Chat Archive](https://minx-chat.github.io/chat-archive/)

Check the first and last messages against the chat. If an older message is missing, return to Candy.ai, load the earlier part of the conversation and save again. One archive can hold up to 5,000 messages and 1,000 photo positions, including missing photos. If the extension says the conversation is too large, try a shorter loaded section.

Locked or unreadable photos can appear as gaps. If you have a local copy, choose **Add photo** in the gap. To keep that repair, choose **Save archive**, then **Prepare download** and **Download archive**.

Choose **Continue on Minx** when you want to pick up a one-to-one chat there. When account import is available, your first successful import earns **100 free credits**, once per Minx account. [Candy.ai import steps](candy-ai.md#continue-the-chat-on-minx)

The extension prepares the file on your computer and contacts the photo host to read accessible images. The downloaded ZIP is unencrypted, so anyone you share it with can read the conversation and see the photos inside. For an existing text export or a chat you copied by hand, see the [Candy.ai guide](candy-ai.md).

The saver supports Candy.ai’s signed-in Lifelike chat layout. Unlocked photos appear beside their messages. A voice note keeps its place and includes its transcript if you expanded it. A video keeps its place as `[Video]`. The archive contains no playable audio or video.
