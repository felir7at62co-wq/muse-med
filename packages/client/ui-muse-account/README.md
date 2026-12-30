---
description: "Muse account sign-in and status in Desktop Settings."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-muse-account

English | [中文](README.zh.md)

## Summary

Open **Personal space** from the Muse Desktop sidebar to check your balance and recent usage. The moving dots on your avatar give a rough indication of the credit left without showing a monetary amount in the sidebar.

Use the same Settings page to sign in through your browser, verify your account or sign out. The [Muse account service](../../host/muse-account/README.md) handles authentication. Passwords stay out of model conversations.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Desktop mounts this plugin beside the Host `muse-account` row. Open **Settings → Personal space** or the sidebar **Personal space** entry and choose **Sign in with Feishu**. Muse Dev instead offers **Sign in to the development site**; the website presents its available sign-in methods. With Feishu enabled, the gateway opens the official Feishu authorization page directly. After authorization, confirm the matching device code; the page automatically displays the account after the Host saves its login. Reopen the website or check the result after a connection failure, or cancel the pending login. Closing the account page cancels an unredeemed approval; an already-running save settles first. The first-run dialog uses the same sign-in flow. Existing Host login interfaces and account data remain available.

Each opening verifies the saved login with the gateway before displaying account status. Retry and **Verify sign-in** also request online verification. While the gateway cannot be reached, including HTTP 502, 503, or 504 from its proxy during a restart, the page shows **Cannot reach MUSE right now. Retrying.** with a retry action, keeps the saved session, and verifies again automatically until the gateway answers; a pending browser sign-in keeps checking through the same outage. A confirmed invalid session shows the configured sign-in entry, with **Your sign-in expired. Sign in again.** above it until a browser sign-in starts; other refusals, such as HTTP 403, show an error. Verification success is not persisted as a trusted flag. Successful verification on retry also advances the first-run sign-in page. Closing a page ignores its delayed status, sign-in and sign-out results; an accepted Host sign-in can still update the saved session.

After verification, the top of **Settings → Personal space** shows your avatar, account name, workspace when available and **Remaining balance** in yuan. Muse reads your personal balance independently of your profile and token usage. An unverified account shows no amount. If the Host lacks the balance method, the field reads **Unavailable** and the other account features remain accessible.

For a funded account, the avatar shows the available share of all credit received. The dark dots recede as you spend and can fill the circle again after a new allocation. The balance already accounts for transfers out and pending charges. With an enforced limit, only a faint pattern of dots remains when that allocation runs out. Sparse, evenly spaced dots indicate disabled credit, usage tracking with no balance, an account with no allocation or a signed-out session. Three still dots in the center indicate an unavailable reading. Check **Personal space** for the status. The sidebar tooltip never shows an amount. The avatar respects reduced motion.

Expand **Manage account** below usage, profile and team details to verify your sign-in, check available connectors and computers or sign out. **Sign out** is separate from the other actions. The section shows **User management** only when the Host returns a verified administrator identity and an administration URL. Reverification immediately hides that entry until it succeeds again. Cached or ordinary identities never show it. The button opens the Host-validated administration URL without appending credentials and shows **Opened in your browser.**, because Desktop opens it in the system browser and the app itself does not change.

In **Manage account**, choose **Connector status** or **My computers** to request that list from the Host. Muse shows only connectors offered to your account and their status. Choose **Settings** to open the corresponding connector page in your browser. The list omits tokens and raw provider errors. Computers show their names, operating systems and online state. Offline computers also show the last connection time when known. If the Host supplies a computer list URL, you can open the list in your browser. Older Hosts that provide only the website still open it directly. Set your official Jubian MCP key under **Settings → Jubian**. The list omits the legacy Jubian sign-in and retains the separate billing connector when authorized.

An empty list has its own message. Retry a failed read or a read that exceeds `detailsTimeoutMs` manually. **Refresh** reads the open list again. Switching or closing a list, verifying again or signing out clears the results and drops late replies. Reading a list leaves usage data unchanged.

The usage summary defaults to **Last 30 days** across this account's devices. The heading is **Token usage** unless the service also supplies recorded history. Choose another period or **Refresh usage** to update the summary. While a new period loads or after it fails, the page names the requested period and the period still on screen. The dates remain with the displayed report. An empty page of request details does not mean the entire period is empty. The summary shows total, input and output tokens alongside the request count. Relay summaries flag requests with no reported usage. Expand **Request details** for the available status breakdown, individual records, sources and page controls. Opening or closing a section does not request the data again.

For services that report usage with the profile, **Token usage** offers today, the last 7 or 30 days, or all time. The summary starts with total, input and output tokens and shows request coverage. Cached input and reasoning count toward input and output respectively. Hover over an abbreviated total for the exact count. The request table keeps exact counts, distinguishes gateway observations from Desktop direct reports and displays missing fields as **Not reported**. Totals include known values only. Direct reports can be missing, including after offline requests, so these figures cannot establish supplier billing totals. **Request details** also contains model and Beijing-date summaries. A details read that exceeds `detailsTimeoutMs` fails and its late response is discarded. Before any details have loaded, the page offers **Account details did not load. Click to retry.**

Services with the personal relay ledger show the available request totals and cursor-paginated records independently. The page reads these usage records apart from the profile, groups and departments, so each part appears as soon as its own read answers. A usage page that has not answered within `usageTimeoutMs` counts as failed and its late answer is discarded; before any usage page has loaded, the usage card shows **Usage did not load · Retry** while the rest of the page stays. Their periods use UTC and offer today, the last 7 days, and the last 30 days. Pagination retains the displayed date range; refreshing reads only the usage records again, returns to the first page and recalculates the selected period. The page identifies unobserved direct, custom, and rented channels, retains unknown counters, and omits unavailable model and day summaries. When the service provides a personal profile, it also shows account dates and administrator-assigned Muse groups. Account-level Feishu department paths and their synchronization time can also appear from the service's verified personal workbench when detailed profiles are unavailable. Missing profile, group, or department information has its own availability notice; it does not imply an empty membership or hide recorded usage.

When the service supplies history, **Recent usage** shows the selected UTC period. Expand **Recorded historical totals** below it for the separate Beijing-date interval, recording start, per-field report counts and any incomplete-read warnings. A complete read with no requests shows an empty state and leaves unreported token fields unknown. Period changes, pagination and refresh affect recent usage only. The two intervals overlap, so do not add their totals.

Expand **Account profile** for your account ID and available dates. **Team and organization** groups your linked Feishu identities, department paths and administrator-assigned Muse groups with their descriptions. The page distinguishes a missing directory permission, a temporary sync failure and an identity that needs another Feishu sign-in. A Feishu tenant ID appears separately from department membership. Reverification and sign-out hide private details immediately and discard delayed replies. If a details read detects an expired sign-in, the page also hides administrator access and asks you to sign in again.

Existing Desktop compositions continue to supply the required `feedbackUrl` setting for compatibility. It accepts HTTPS pages without URL credentials; local gateways may use HTTP only on `localhost`, `127.0.0.1`, or `[::1]`, with an optional explicit port and a non-root page path. The optional `gatewayRetryMs` setting is the wait between automatic verifications while the gateway cannot be reached: whole milliseconds from 1000 to 60000, default 3000. The page accepts the legacy `videoBatchPollMs` setting (1000 to 60000 whole milliseconds, default 5000) without polling video batches. The optional `detailsTimeoutMs` setting is how long the page waits for one account-details read: whole milliseconds from 1000 to 120000, default 20000. The optional `usageTimeoutMs` setting is how long the relay usage card waits for one usage page: whole milliseconds from 1000 to 120000, default 15000.

In Muse Desktop this plugin also provides delivery for the existing message and task feedback dialogs through `museAccount.feedback`. Their submissions use the saved Desktop login and arrive in the account opinion inbox. The [dialog package](../ui-message-feedback/README.md) owns the optional excerpt choice, retained drafts, and receipt acknowledgement. Missing Muse delivery never becomes a local-only success; other profiles retain their local feedback behavior.

The account plugin no longer mounts the DS Bot background bubble or requests video batch updates. The Host continues to own video batch operations and existing data.

The sidebar shows one account button beside connection and update status. The expanded button includes its label; the collapsed button uses a compact icon with a tooltip.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The Host and Client compile through `tsconfig.host.json` and `tsconfig.client.json`; the package root config only combines these programs. The browser bundle mounts the generated `museAccount` Remote contribution, then registers locale copy, the Settings section, the sidebar launcher, and the first-run sign-in panel. It only exposes bounded status and error codes from the Host; saved cookies remain in the Host process. No runtime invariant companion is published because these registrations are visible through their owning slot and Remote registries, with no separate state to reconcile.

The sidebar account button exposes `data-muse-account-launcher` for native controls to open Settings without depending on its localized label.

In Muse Desktop, the sidebar and Settings share one in-memory `museAccount.credit()` result. The client reads it when first displayed and refreshes after account verification or a login change, when a session becomes idle, and when the page becomes visible or reconnects. It coalesces concurrent reads and does not poll. A desktop login change hides the previous balance, private reports and management controls and discards pending replies. Choose **Verify sign-in** to load the current account. A refused or rate-limited read pauses background refreshes until the login changes.

-----

<a id="further-exploration"></a>
## Further Exploration

- [Muse account Host](../../host/muse-account/README.md) — login storage, model routing, and speech access.
- [Desktop composition](../../../apps/desktop/README.md) — packaged profile and user flows.

-----

<a id="model-experience"></a>
## Model Experience

### Request context and condition

#### What the model sees

The `museAccount` Remote namespace serves browser requests. This UI plugin adds no model-facing tools or prompt text; the Host package owns account-authorized model and speech services.

#### Token effect

The UI contributes no model tokens.

#### KV Cache effect

The UI does not change the model request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Account operations require the configured Muse gateway. The Host package documents the deployment and same-user file-access limits.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
