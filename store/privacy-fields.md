# Candy Chat Saver · Privacy practices and reviewer notes

## Single purpose

Save the loaded messages and accessible photos from one Candy.ai conversation chosen by the user as a readable archive on their device.

## Permission justifications

| Manifest permission | Text for the dashboard |
| --- | --- |
| `activeTab` | When the user opens Candy Chat Saver, it checks whether the active tab is on Candy.ai. After the user chooses Prepare archive, temporary access to that tab lets the extension capture the selected conversation. It checks that the tab still contains the same conversation before reading messages or photos. |
| `scripting` | After Prepare archive, the extension runs its bundled scripts in the selected Candy.ai tab to read displayed speakers, message order, text and unlocked message photos. If the user selects Load older messages, a bundled script briefly scrolls the chat so the site can load earlier messages. |
| `https://cdn.candy.ai/*` (optional) | An unlocked photo already displayed in the selected chat may be served by this host. If the visible pixels or ordinary public request cannot supply the image, Try missing photos again can ask Chrome for access to this specific host. A URL with a query string is requested only while Chrome grants access to the host. The user can keep the gap and still download the archive. |
| `https://private-cdn.candy.ai/*` (optional) | An unlocked photo already displayed in the selected chat may use a signed address on this host. If the extension cannot copy the displayed pixels, Try missing photos again can ask Chrome for access to this host. The extension sends the existing image address only to the issuing host, over HTTPS, while Chrome grants that permission. It skips locked photos. |

On a subsequent capture, Chrome may still grant a host permission the user previously approved. Direct image requests omit cookies, login headers and the referring page. A photo URL can itself contain an access token. [Manifest](../extension/manifest.json) · [Photo requests](../extension/photo.js) · [Permission checks](../extension/popup.js)

## Remote code

**No.** All executable code, including chat capture, scrolling and ZIP creation, ships in the extension package. Downloaded PNG, JPEG and WebP images are handled as data. The extension executes no downloaded scripts or WebAssembly. [Google’s remote-code field](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy#declare_any_remote_code)

## Data usage

Google’s form asks which types of user data the extension collects. Its policy separately defines *handling* to include using or transmitting data and requires disclosure even for on-device processing. Here the archive and working transcript stay on the device. Individual photo requests can reach Candy.ai and its photo hosts. Minx receives neither the transcript nor the downloaded archive. [Dashboard fields and examples](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy) · [Google’s user data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)

| Dashboard data type | Suggested declaration for this build | What happens |
| --- | --- | --- |
| Personal communications | Select | The extension reads the user's chosen chat and saves its messages and expanded voice-note transcripts locally. |
| Website content | Select | It captures the conversation title, displayed text, order, photos and photo positions. It can request eligible images from the host shown in the source page. |
| Personally identifiable information | Select | The selected text, character heading and photos can contain identifying names or details. The user's own speaker label is “You.” The extension does not inspect the user's account profile. |
| Authentication information | Select | A signed image URL can contain a credential scoped to that photo. An eligible request sends that URL back to its originating host. The extension omits source photo URLs from the archive. It does not read account cookies, passwords or login forms. |
| Location | Select for IP address exposure | An image host can see the network IP address on a direct request. The extension does not request GPS, infer location, or save IP addresses. |
| Web history | Leave clear for the dashboard’s *list of pages visited* definition | The extension briefly checks the active tab address and conversation identifier. It reads only a selected chat and its photo locations. It does not build a history of visits or access Chrome’s history database. Disclose the active-tab and resource URL handling in the policy. |
| User activity | Leave clear | Optional history loading stops on user input. It checks that an input event occurred, without recording clicks, keys, pointer positions, browsing behavior or activity logs. |
| Health information / Financial and payment information | Leave clear | The extension neither seeks nor extracts medical, payment or financial records. Words a user previously typed are preserved as part of the conversation. |

Displayed pixels can be saved without an image request. When a direct request is needed, the destination receives the image path, any query string and ordinary connection information. Optional scrolling can cause Candy.ai itself to load more history through its existing page session. The working copy lives in memory. The unencrypted ZIP remains where the user saves it. [Extension privacy policy](https://minx-chat.github.io/chat-archive/candy-chat-saver/privacy/)

## Limited Use certifications

The reviewed implementation supports each of the dashboard's three certifications. The publisher confirms them for the release being submitted.

1. The extension makes no sale of user data. A request to the original image host serves the photo the user asked to save.
2. The extension uses the selected chat and its photo addresses solely to build the requested local archive. It has no advertising, analytics, model training or developer-side transcript review.
3. The extension uses or transfers no data for creditworthiness or lending decisions.

**Privacy policy URL:** [Candy Chat Saver privacy policy](https://minx-chat.github.io/chat-archive/candy-chat-saver/privacy/). The public policy describes the optional photo requests and states the project's Limited Use commitment. [Google’s Limited Use policy](https://developer.chrome.com/docs/webstore/program-policies/limited-use)

## Test instructions for the private reviewer field

1. In a fresh desktop Chrome profile with the extension installed, open `https://candy.ai/ai-girlfriend/kara-prescott` and follow the site's normal access requirements. During validation this page displayed one public greeting and no chat-attached photos while signed out. Live availability and counts can change.
2. With the greeting visible, open Candy Chat Saver, leave **Load older messages** unchecked, and choose **Prepare archive**. Keep the source page open. Check the counts, choose **Download archive**, then use **Open saved archive** in the linked viewer to reopen the ZIP. [Chat Archive viewer](https://minx-chat.github.io/chat-archive/)
3. A text-only greeting will not trigger photo permission prompts. To check the photo path without a private or paid account, run the repository’s installed-extension test with its fictional chat and local image responses. In a checkout of the submitted release with Node.js 22.22 or newer, run `npm ci`, `npx playwright install chromium`, `npm run build`, then `npm run test:extension`. It exercises the packaged extension, optional photo access and reopening the result. [Installed-extension test](../tests/extension/acceptance.mjs)
