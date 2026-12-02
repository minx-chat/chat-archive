# Release Candy Chat Saver to the Chrome Web Store

Google requires the first item upload in the Developer Dashboard. Once that revision is live, the **Chrome Web Store release** workflow can upload and submit subsequent versions under the same item ID. It runs on pushes to `main` and can be started manually on `main` from the Actions tab. [Release workflow](../.github/workflows/chrome-web-store.yml) · [Chrome Web Store API guide](https://developer.chrome.com/docs/webstore/using-api)

## Submit the first release

1. Open the successful **Chrome Web Store release** run for the intended commit. It tests and builds the package with or without a linked Store identity. Download the artifact named `candy-chat-saver-<version>-<full Git SHA>-attempt<run attempt>` and extract it. Keep its `provenance.json` and run URL. Match the commit and version to the run, then check the SHA-256 of the enclosed `candy-chat-saver.zip` against its recorded package digest. GitHub also reports a separate digest for the artifact wrapper.
2. Sign in to the Chrome Web Store Developer Dashboard with two-step verification enabled. Select the Minx publisher, choose **New item**, then upload that exact `candy-chat-saver.zip`. Its `manifest.json` is at the root of the ZIP. A human publisher member with **Item Manager**, **Editor** or **Admin** access can manage items. [Chrome publisher roles](https://developer.chrome.com/docs/webstore/share-ownership)
3. Complete the store listing, privacy disclosures and distribution settings. The [store assets](../store/) include the icon, screenshots and promo image. Check the preview, select the intended visibility, then submit for review. [Google’s publishing guide](https://developer.chrome.com/docs/webstore/publish)
4. Record the **publisher ID** from **Publisher → Settings** and the **32-character item ID** from this item’s **Package** tab. Each future release updates this same item. When the first version goes live, save the published listing URL alongside the run URL, commit, version and ZIP digest. [Find both IDs](https://developer.chrome.com/docs/webstore/using-api)

Once Google approves a publicly visible listing, open it to verify its item ID. Set the separate repository Actions variable `CWS_PUBLIC_ITEM_ID` to that verified ID and rerun the Pages workflow on `main`. The install page then offers the official Store listing alongside the manual ZIP download. `CWS_ITEM_ID` identifies the API item and may refer to an unpublished or private listing. Only `CWS_PUBLIC_ITEM_ID` controls the public Store button.

To check the downloaded package, open a terminal in the extracted artifact folder. On Windows, run `Get-FileHash -Algorithm SHA256 -LiteralPath 'candy-chat-saver.zip'` in PowerShell. On macOS, run `shasum -a 256 candy-chat-saver.zip`.

## Identify or reproduce a package

The first commit that sets the extension manifest’s base version to `0.3.0` builds version `0.3.0`. Subsequent first-parent commits on `main` that change extension build inputs produce `0.3.0.1`, then `0.3.0.2`, and so on. A landing-page-only commit keeps the same extension version. Setting a new base in the extension manifest restarts the count at that base.

To reproduce a release, use a full Git checkout at the precise workflow commit. Install the locked dependencies with `npm ci`, then run `CWS_RELEASE_BUILD=1 npm run build` in a POSIX shell or set `$env:CWS_RELEASE_BUILD = '1'` before `npm run build` in PowerShell. Compare `dist/candy-chat-saver.zip` with the SHA-256 in the run’s `provenance.json`. The Pages download and the Store submission use the same release build.

## Link the release identity

Use an existing Google Cloud project you administer or create one for the publisher. Enable the Chrome Web Store, IAM, Resource Manager, Service Account Credentials and Security Token Service APIs. Create a dedicated service account in that project. The publisher link grants it Web Store access. The service account needs no project-wide Editor or Owner grant. [Chrome’s service-account setup](https://developer.chrome.com/docs/webstore/service-accounts) · [Google Cloud deployment federation](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines)

In the Developer Dashboard, select the publisher that owns Candy Chat Saver, then add the service account’s email in the account’s **Service account** setting. Publisher Editors and Admins can change publisher settings. Google allows one linked service account per publisher. If an account is already linked, coordinate with its owner before changing that publisher-wide setting. [Chrome’s service-account setup](https://developer.chrome.com/docs/webstore/service-accounts) · [Publisher role permissions](https://developer.chrome.com/docs/webstore/share-ownership)

Create a **Workload Identity Pool** and an **OpenID Connect** provider. Set the issuer to `https://token.actions.githubusercontent.com` and use the default audience. Get the numeric repository and owner IDs from GitHub with `gh api repos/minx-chat/chat-archive --jq '[.id, .owner.id]'`. Map the following attributes in the Google Cloud provider. [Configure GitHub workload identity](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines)

```text
google.subject=assertion.sub
attribute.repository_id=assertion.repository_id
attribute.repository_owner_id=assertion.repository_owner_id
attribute.ref=assertion.ref
attribute.workflow_ref=assertion.workflow_ref
attribute.event_name=assertion.event_name
```

Set the provider’s attribute condition to admit the repository’s release workflow on `main`. Replace `OWNER_ID` and `REPOSITORY_ID` with the numeric values from GitHub.

```text
assertion.repository_owner_id == 'OWNER_ID' &&
assertion.repository_id == 'REPOSITORY_ID' &&
assertion.ref == 'refs/heads/main' &&
assertion.workflow_ref == 'minx-chat/chat-archive/.github/workflows/chrome-web-store.yml@refs/heads/main' &&
assertion.event_name in ['push', 'workflow_dispatch']
```

On the **service account’s** IAM policy, grant `roles/iam.workloadIdentityUser` to this repository principal. Use the numeric project **number** of the identity pool in both resource paths. The release job uses GitHub’s `id-token: write` permission to impersonate the linked service account and request a short-lived OAuth access token with the scope `https://www.googleapis.com/auth/chromewebstore`. This setup requires no stored private key or refresh token. [Google’s IAM binding guide](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines) · [Google authentication action](https://github.com/google-github-actions/auth)

```text
principalSet://iam.googleapis.com/projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/POOL_ID/attribute.repository_id/REPOSITORY_ID
```

## Enable automatic updates

After submitting the first revision through the Dashboard, open **GitHub → Settings → Secrets and variables → Actions → Variables** for `minx-chat/chat-archive`. Set these four repository variables together. You can do this while the first version is under review.

| Repository variable | Value |
| --- | --- |
| `CWS_PUBLISHER_ID` | ID shown for the owning Web Store publisher |
| `CWS_ITEM_ID` | Extension ID from the item’s Package tab |
| `CWS_SERVICE_ACCOUNT` | Email of the service account linked to that publisher |
| `CWS_WORKLOAD_IDENTITY_PROVIDER` | `projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/POOL_ID/providers/PROVIDER_ID` |

The workflow builds a new artifact for each run attempt. With all four variables unset, it stops after verification. The workflow rejects a partial configuration. With all four variables set, runs serialize changes to the same item. Keep Dashboard uploads and submissions out of that window. The Store’s status API gives revision and review information but does not supply a reliable digest for matching an existing draft to the workflow’s ZIP.

While the first version is under review or staged, a push or manual workflow run verifies that GitHub can read its Store status and completes without uploading. Once the first version goes live, the next push to `main` checks for an update. If you already have a newer extension build on `main`, you can run the workflow manually as soon as the first version is published.

If a newer revision is ready while another version is in review, the workflow preserves the existing submission. After the review finishes, the next push to `main` or a manual run on `main` retries the current release. A matching version already under review or published is a read-only success.

Large or slow uploads can return `IN_PROGRESS` before Google identifies the uploaded version. While holding the item’s publication lock, the workflow polls for a new success before it submits. If an earlier upload already showed success, the workflow must observe processing start again and then succeed. If the status stays ambiguous, compare the draft on the Dashboard’s **Package** page with the intended run before submitting it there. The asynchronous status is shared across uploads for the item. [Upload response](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/media/upload) · [Item status](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/fetchStatus)

If an upload or submission request fails after it may have reached Google, inspect the item’s **Package** and **Status** pages before rerunning. Compare the draft, pending and published versions to the intended run and preserve its package digest. Resolve any unexpected draft or version in the Dashboard first. A successful submission means the revision reached Google for review. Confirm publication from the published revision and Store listing. [Chrome’s status and publishing guide](https://developer.chrome.com/docs/webstore/using-api)
