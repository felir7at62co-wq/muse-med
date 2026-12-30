# ds-bot

The DS Bot plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (dsh). It turns dsh into a team of long-lived Bots that talk to you, to each other and in group chats. See the [project page](../README.md) for an overview, install steps and screenshots.

Tested with dsh `0.2.2-rc.5` (Web and Desktop).

> For LLM/automated operations, diagnostics, upgrade playbooks, and recovery, see [Self-Maintenance & Operations Reference](../docs/self-maintenance.md) and the bundled [`ds-bot-maintenance`](src/host/skills/ds-bot-maintenance/SKILL.md) skill. For capabilities, connectors, standalone DSH plugins, local ACP CLIs, and `ds-bot` extension development, see [Plugin & Extension Development Reference](../docs/plugin-development.md) and the bundled [`ds-bot-plugin-dev`](src/host/skills/ds-bot-plugin-dev/SKILL.md) skill.

## Features

The Muse spider in Bot details and on a Main Bot's tile is drawn in parts, so its legs move: it breathes and taps a leg at rest, taps while thinking, types while working, hops and waves for a request for user input, sits lower while waiting for a teammate, and jumps once after a successfully completed turn. Bot animation set to Quiet keeps it still at rest; reduced interface motion leaves only the blink, and motion off or the system's reduced-motion setting stops it.

Main Bots appear at the top of the sidebar in Main Bot order. A Bot linked to an enabled Feishu connection shows the Feishu mark on its avatar, including Bots bound to a group chat or direct message.

Open **Inbox** in the sidebar to review waiting items across Bots and group chats. A pending desktop app request offers **Deny**, **This time**, and **Always** in the Inbox. A computer handoff can open the Bot’s computer panel for the current request.

- **Long-lived Bots**: each Bot is a dsh Session in the "DS Bot" workspace, with its own name, role, instructions and model.
- **Working folders**: a Bot can work in a folder you choose instead of the team workspace, and a group chat can set one folder for all its members there. Pick it in the Bot's details panel or the group's settings, or ask a Bot (`update_bot`, `update_group`). After a change, the chat goes on in a fresh part that starts in the new folder. When a Bot sets a folder outside the team workspace, or adds a Bot to a group that works in one, it asks for your approval if those Bots can only write in their folder. Folders that hold dsh data (`$DSH_HOME`, the team's data) are refused. The team workspace itself moves in Settings > General > Locations; Bots and groups that work there go on in a fresh part in the new folder, and the old folder keeps its files.
- **Permission presets**: each Bot runs with its own dsh permission preset (Read only, Workspace or Full access), set in its details panel. A group chat can run all its members with one preset there, in place of their own: turn on **Same for every member** under Permissions in the group's settings. Only you set permissions; Bots cannot change them.
- **Bots work together**: `message_bot` sends a message to another Bot, `create_bot` and `update_bot` add and set up Bots (including a profile photo from a local image file or a data URL), and `ask_user` asks you a question without blocking the other Bots. `show_view` draws a card in a Bot's own chat — text, metrics, tables, charts, inputs with local formulas, progress, choices, confirmations, short forms and sandboxed HTML; an interactive card waits for your answer. `/side` (or **Side chat** in the panel's `···` menu) opens a side chat in the right panel that answers from a snapshot of the Bot's chat without running tools or interrupting its work. A Bot can also be marked **Private** in its details panel: other Bots cannot read its working folder, memory or chat, and its outbound sharing needs your approval.
- **Group chats**: in admin-first mode the admin answers first and calls in other members with `@Name`; in all-members mode members speak in order. Members `@`-mentioned in the same message start work in parallel. Type `@` to pick a member from a list, or use **+ → Reference a chat** to attach another Bot's chat as context. A member with nothing new to add stays quiet (`[PASS]`). For multi-stage work, the admin can align on and run a group **Goal** (`group_goal`), assigning tasks per stage and checking evidence before advancing. Each member has its own hidden Session per group, so a group never reads a Bot's private chat.
- **Roles and permissions**:

  | Who | Can do |
  |---|---|
  | You | Everything |
  | Main Bot (there can be more than one) | Create Bots, change other Bots and manage every group; only the user deletes Bots |
  | Group admin | Manage its own group only (name, notice, members, reply mode) |
  | Member | Speak in the group, `@` another member, and post into its groups from outside them |

- **Long chats stay inside the model's window**: dsh's own compaction never runs on a Bot's Session. When a turn ends past the check line (a share of the model's context window), a small separate model call, the context steward, reads the latest messages of the chat and decides once. If the work is still under way, the chat is condensed in place into a checkpoint: a handoff summary plus your recent messages word for word. If the work has reached a stopping point, the Bot writes a handoff note and continues in a new part. Either way you still see one chat, with no marker. Earlier parts and condensed messages stay searchable in a full-text index (`node:sqlite` FTS5) through `read_own_chat`.
- **Memory**: each Bot keeps notes across all its conversations, each group chat keeps its own for its members, and the team shares one more. See [Memory](#memory).
- **Web search**: see [Web search](#web-search).
- **Bot browser (dsh Desktop and the desktop app)**: see [Bot browser](#bot-browser).
- **Images**: for a model that cannot read images, a vision model first turns the image into text.
- **DeepSeek services**: an official API key can give any model independent OCR, DeepSeek TTS and DeepSeek dictation, each turned on explicitly in Settings → DeepSeek services. The key stays in Settings → Models. See [DeepSeek services](#deepseek-services).
- **Secrets**: a Bot asks for an API key or token with a card in its own chat and never sees the value. See [Secrets](#secrets).
- **Usage**: Settings → Usage shows token usage by time (24 hours to 12 months, or days picked on a calendar), by Bot and by model, with a page for each Bot and each model. Calls that a Session logs are read from the logs, so older chats count too. Calls that leave no log (checkpoints, handoff notes, the steward, image readings, dsh titles and compaction) are counted while they stream, from the time the plugin runs. The Usage overview also holds the owner's spending limit, which stays available while usage records load or if the read fails. Jubian connection status appears under Settings → Connectors.
- **Bot details** hold the name, role, instructions, model, working folder, permissions, privacy, computer use and scheduled tasks. Choose a drawn character and color or reuse a photo from the avatar library. Settings → Bots holds Bot animation, lists all Bots and manages retained private-Bot folders. Opening a hidden Bot there restores its sidebar entry. Use the sidebar menu to assign a Main Bot or confirm deletion.
- **Sidebar**. Drag the sidebar's right edge to change its width or switch to the avatar rail. In a window narrower than 560px, the top-left button opens it as a drawer over the conversation. Escape or choosing a conversation closes the drawer.
- **Working folder files (Muse)**: the Files tool in a Bot's details lists its working folder. A file opens as a tab of the panel's strip, beside the side chats: Markdown as the chat draws it, text and code as written, a Word file's paragraphs and tables, and images. PDF, Excel, PowerPoint and other documents open in DSH's file preview in the right column (**Full preview**), which also shows in full a file the tab shows only the beginning of. The paperclip in the tab's header puts the file into the Bot's message box. A Bot keeps its file and terminal tabs when its chat goes on in a new part, and a terminal keeps running in the part it started in; a file tab opened before the Bot's working folder changed says so instead of showing a file of the new folder. The panel reads files only inside the working folder, never through a link that leads outside it.
- **General** holds the team's appearance, message layout and widths, interface motion, default model for new Bots, and locations. Settings has separate pages for group chats, connectors, IM, Skills/MCP, usage, and scheduled tasks.
- **Async background work**: foreground chat always stays responsive. Slow shell commands move to background jobs automatically after a configurable timeout (default 5 seconds), Bots can start background tasks (`task_start` / `task_send` / `task_stop` / `task_list` / `task_read`), and sending a new message to a busy Bot hands the in-flight turn to the background. Muse shows this work as the bubbles around the Bot's avatar.
- **Feature packs**: team-library MCP servers, skills and packs can be set per Bot to **Always**, **Catalog** (one-line prompt index loaded on demand with `use_pack` / `drop_pack`), or **Off**. Main-only admin tools (`team-admin`) are hidden from ordinary Bots automatically.
- **Who may change skills**: by default a Bot saves, deletes, attaches and detaches skills with `save_capability`, `delete_capability`, `attach_capability` and `detach_capability` (a Main Bot any skill, another Bot the ones it made that no other Bot uses). With the Host config `capabilitySkillWrites: owner` those four tools refuse anything that is a skill or a pack that lists one, and the refusal tells the Bot to use the feedback inbox (`muse_feedback_submit`, title starting 「【技能改法】<skill name>」); the owner's Settings page, the owner API and the Bot's own learning card (saved after the user approves it) still save skills. MCP servers and packs without skills are unaffected. The value must be `bots` (the default) or `owner`.
- **Local agents, IM, phone/browser remote, computer use**: connect local coding-agent CLIs as Bots and bridge Bots/groups to the IM platforms (Feishu above all). Muse's Bot panel and Settings carry the Muse-specific surfaces described below.

## Install

The [project page](../README.md#install) has the full steps for dsh Desktop and dsh Web. In short:

- dsh Desktop: Settings → Plugins → add `ds-bot` (npm), a `.tgz` file, or `github:Fei-Craft/DS-Bot#v<version>&path:/ds-bot`.
- Command line: `dsh plugin --profile desktop add ds-bot` (or `--profile web`).

To work on the plugin from a checkout, add it to a dsh profile as a linked dependency and a bundle:

```json
{
  "dependencies": { "ds-bot": "link:/path/to/ds-bot" },
  "dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "ds-bot"] } }
}
```

Run `pnpm install` in the profile folder, then start dsh from the deepseek-harness repository:

```sh
pnpm -s dsh --profile web --no-open
```

The first time the team opens, the plugin creates a Main Bot called Chief.

**If DSH was upgraded and the Bot team does not start**: a profile can keep its own pinned copies of official DSH packages (for example `@deepseek-ai/dsh-web-app` at the version before the upgrade). DSH then mounts the new installation's rows against those older modules, disables the rows whose versions do not match, and a plugin that injects their services — the Bot team's `sessionController` and `workspaceRegistry` — stays pending. This is a diagnostic/repair tool you run by hand — DS Bot never invokes it on its own. The doctor names the pins the running DSH does not satisfy; `--fix` removes only those (a version range the running DSH satisfies is kept, and only DSH runtime/bundle packages are considered), then runs `pnpm install` in the changed profile so a restart needs no separate manual install. If that install cannot run, it prints the exact command. Chats, settings and credentials are not touched:

```sh
npx ds-bot doctor
npx ds-bot doctor --fix
```

The doctor reads the profiles' `package.json` files only. If DSH still does not start after a clean report, an older copy may be a transitive dependency that another plugin brought into the profile; the report names `pnpm why @deepseek-ai/<package>` so you can find the plugin that carries it. The doctor never removes such a copy, because that would break the plugin that needs it.

**Upgrading from the legacy `dsh-bot` package**: earlier builds used the package name `dsh-bot`. Remove `dsh-bot` from the profile before you add `ds-bot`, because both use the plugin id `bot`. Your team, chats and secrets stay where they are (see [Data and backups](#data-and-backups)); saved browser settings, the theme and Bot colors move over the first time DS Bot opens.

## Configuration

Options go in the profile's `cordis.patch.yml`, under the `bot` entry. All of them are optional.

```yaml
- id: bot
  name: ds-bot
  config:
    workspace: /path/to/workspace   # where the Bots work; default <home>/workspace
    home: /path/to/bot-data         # where the team is saved; default $DSH_HOME/bot
    checkRatio: 0.8                 # share of the model's usable window where the steward decides
    # checkTokens: 380000           # optional absolute token cap on the check line; unset follows the model's window
    browser: true                   # force the Bot browser on or off; default on in Desktop and the desktop app only
    memory: true                    # false turns memory off: no memory tools, section or panel
    memoryReview: true              # false leaves memory to the Bots' own bot_remember calls
    diagnosticsFile: false          # keep the error log in memory only; default <home>/logs/diagnostics.jsonl
    userReplyReminderMs: 1800000    # time before an unanswered question or view card gets one reminder
    userReplyEscalateMs: 7200000    # time before a card still unanswered is reported once to the Main Bot as a notice; nothing is blocked or closed
    scheduleViewHoldMinutes: 30     # minutes an open view card holds a timed round of its chat; later the round runs with the card still open; 0 never holds
    autoRetryMinutes: [2, 5, 10, 15]  # delays before a Bot's own-chat turn that a 502/503/504, timeout or dropped connection stopped is tried again; [] turns it off
    scheduleQuietRemindRounds: 3    # quiet scheduled rounds in a row (only reading, a line of reply) before the task's Bot is told and decides; 0 turns it off
    scheduleQuietPauseRounds: 24    # quiet rounds in a row before a task not marked as monitoring is paused; 0 turns it off
    scheduleBlockedWarnRounds: 3    # scheduled rounds in a row turned away before the Bot's first step before the host warns and list_team_schedules marks the task; 0 turns it off
    quotaNoticePercents: [50, 80, 95, 100]  # Muse: used shares of the person's money at which a Bot's own chat hears what is left
    quotaReadMs: 60000              # Muse: how often the person's money is read again for those notes
    updateCheck: true               # look for a newer DS Bot and a verified DSH when a window opens; default off
    updateRegistry: https://registry.example/   # ask only this npm registry for updates
    github: false                   # hide the GitHub connector; default shown in Connectors
    taskRouting:                    # optional Main Bot routing for independent tasks
      enabled: true
      mode: auto                    # automatic assignment in this profile
      flash: muse-cloud-jubian/deepseek-v4.1-flash-1017   # routine card; this is the default
      pro: muse-cloud-jubian/gemini-4-argon               # advanced card; this is the default
```

The chooser groups Muse account models by their maker. Personal model configurations keep their provider names in the chooser.

**Waiting for an answer**. An unanswered question or interactive view appears separately from work running in other conversations. An open card becomes overdue after 30 minutes by default. The writing host records and sends one reminder, and the card stays available for an answer or dismissal in its own conversation. Clients can read open-card status by Bot in `work.userWaits`.

**Approvals in the chat (Muse)**. An approval a Bot's own chat waits for shows at the call that asks, like an `ask_user` card, with the command, path or address in full, and the message box stays usable. Only its two buttons answer it: no letter keys and no Enter. An answered card folds in place for as long as the window stays open. A call the transcript does not draw, such as one in a hidden Bot-to-Bot turn, keeps DSH's card in place of the message box. Under the full-permission policy, which makes DSH reject every approval without showing it, a browser post, upload or download, what a private Bot sends to others, a folder grant and an action a local agent asks for are allowed once instead; a browser deletion still asks, through `approval.requestAsk`, and shows its card there.

Muse keeps the full spending explanation on approval cards and in the Inbox. Opening a question from the Inbox takes you to the live Session that asked it. A scheduled task counts only completed quiet turns toward a reminder or pause. Transcription backlog limits count in-flight and pending work for the same drama.

**Bot settings (Muse)**. Other plugins keep a small JSON setting on the Bot that speaks in a conversation through the `museBotSettings` service (`get`, `set`); only `video` exists, the parameters the video tools use until the person changes them. A conversation no Bot speaks in has none.

**Company (Muse)**. The Main Bot reads company systems, people, usage and model-request records from the company console with `company_status`, all read-only, as the signed-in Muse account. The owner and the full administrators read everything; a lead reads usage and model requests for themself and their members only, so those figures are the group's and not the company's (the answer's `scope` says which, and its `coverageNote`, when present, must be passed on); everyone else reads none. Usage counts chat in tokens, which is not priced, and paid image and video generation in yuan. The Main Bot reads it only from its own chat and only when the user typed the message in Muse: a turn started by a chat app, another Bot or a schedule gets none. A Main Bot that a group or another person also reaches in a chat app gets none either, because they could ask it about what was said; those chats need a Bot of their own.

**Money ledger (Muse)**. Every paid call is paid from one money ledger per person on the account gateway. The Main Bot reads it with `muse_quota`: `me` (total, used, left, the group lead who adds money, spending by kind, the last week and how long the rest lasts), `summary` (totals by kind, model, Bot, day or account, for oneself, a person, a group, a department or everyone within reach), `wallets` (the wallets the person may move money between) and `transfers` (a wallet's newest transfers). It reads for the owner's own turns and own schedules. A turn that another of the person's Bots started in the Main Bot's own chat, such as a report back during a scheduled round, reads only `me` and the person's own `summary`. A chat app, a group and another person read nothing. `transfer` moves money within the person's reach and is booked as done through Muse; it runs only for a message the owner typed in Muse in the Main Bot's own chat, which no chat app shares, and with `ask_owner` the owner first confirms it on the money card. Each transfer is sent once under a request id made from its Session and call. If the login changes during confirmation, the transfer stops before dispatch. A lost answer is checked once against the original account's transfer history while that login and turn are active. A missing match leaves the result unknown. If a turn stops after dispatch, the tool keeps its receipt and request id in `MUSE_CREDIT_TRANSFER_STOPPED`. The usage bar clears when the login changes, and the Host drops any balance cached for the previous login. Before a step in a Bot's own chat, when the person's used share has passed another of `quotaNoticePercents` (or fell back after money came in) since the chat last heard it, one context message states the facts, such as 「账户额度（所有 Bot 合用，不是你这个任务的花费）：已用 80%，剩 ¥1,000.00（共 ¥5,000.00）；累计花在聊天 ¥3,900.00、转写 ¥23.41；组长 王五」; groups and chats a chat app shares never get it. Paid calls carry the Bot they were made for as a report label (`museCallLabels`), which never changes who pays.

**Spending limit (Muse)**. Spending below the owner's limit goes ahead without a card, in every permission mode; from the limit up the owner confirms it on the approval card. The limit is 1,000 yuan until changed (the quoted price of the work is the cost, and a price that was not given counts as big). The owner can also set a window in minutes (off by default): what went ahead unasked within it then counts toward the limit, so many small calls cannot add up unseen. The owner sets the limit under Settings → Balance and costs → Spending, and the Main Bot reads or changes it with `spend_limit`: lowering takes effect at once and raising asks the owner on a card. Paid work that other plugins request through the `museSpend` service follows it; work the owner confirms every time, such as a video batch, uses `museSpend.ask`, which always asks on the card whatever the cost. `museSpend.preview` tells such a plugin beforehand whether a price would be asked and why, without asking or counting it, so a quote can say so. Where nobody is watching (another Bot's request, a chat app, a schedule, a group, a sub-task), a spend that would be asked is refused at once. Only a message with the id the Muse page gives (a bare UUID) counts as the owner's own: a chat app's (`im:`), a connected IM account's (`feishu-`, …) and a data station notice (`station:`) never do, and every asking message of a turn must be the owner's.

**Task models**. In a profile with `taskRouting.enabled: true` and `mode: auto`, the Main Bot consults `list_bot_model_cards` before dispatching a new independent task from its own chat. It selects an available tested `task_card` and an optional `task_effort` supported by the current catalog. It calls `message_bot` with `when: queue`, a `request_id`, and a short `routing_reason`. A queued dispatch with a request ID and no selection uses the routine card if available. A Worker’s manual model setting and thinking level take precedence over automatic selection. An exact `task_model` requested by the user overrides the Worker setting and the automatic card. An unavailable selection or unsupported thinking level prevents dispatch.

Cards include current catalog capabilities and dated pricing, connectivity tests, and task comparisons where verified. Dispatch resolves the available catalog again before creating a Session. The gateway chooses the supplier for the selected model.

The receipt identifies the independent Worker Session, model, thinking level, and reason. Its selection remains attached to the task after a restart or handoff. A repeated request ID and identical arguments return the same receipt. Direct chats, follow-ups, and group work use their existing Sessions. In profiles that enable task routing without Auto mode, Main Bots may still select `task_difficulty` (`routine` or `advanced`) or `task_model`. Set `taskRouting.enabled: false` and restart the profile to disable new routed assignments.

### Muse Central

Set `MUSE_CENTRAL_MEMBERS=1` and set `MUSE_CENTRAL_ORIGIN` to the exact administrator Web origin in the cloud profile. The Bot sidebar shows the accounts visible to the signed-in Muse administrator under Company members. Open Data from the right sidebar. Member actions use the account gateway and do not create local Bot Sessions. An account pause requires confirmation and revokes its active Muse logins. The current desktop connection status is pending until a desktop profile implements Central registration.

For a local SSH forward, set `MUSE_CENTRAL_LOOPBACK_ORIGIN` to the exact `http://127.0.0.1` origin and forwarding port. This entry still requires the administrator Web session.

### Use dsh-im for IM

Install `@xmanrui/dsh-im` in the same Host. Set `deliveryHttp: false` on the dsh-im entry if the Host is reachable from other machines. dsh-im owns each platform account and its connection; DS Bot owns chat bindings, access settings and prompts.

To take a dsh-im account of any channel (DingTalk, WeCom, WeCom app, WeChat, QQ, Feishu, Telegram, Discord, Slack, WhatsApp, Matrix, iMessage and Email), add or sign in to the account in the IM plugin's settings, then open **Settings → IM**. Unlinked accounts are listed under **Accounts in the IM plugin**; picking a Bot links the account as a DS Bot connection and hands its inbound messages to DS Bot. From then on the IM plugin no longer answers that account through its own sessions, also after a restart. The link pins the account: if the dsh-im account behind it changes, the connection reports an error until it is removed and linked again.

The `dshIm` plugin option maps existing `im_…` connection IDs to dsh-im Bot IDs for any channel. The older `feishuDshIm` option still works and means the same; one dsh-im Bot can serve only one connection. A Feishu connection whose App ID DS Bot also holds keeps the Feishu bridge: with dsh-im's rich consumer it reads rich text, pictures, files and video (voice becomes text where dsh-im's speech service is set up and arrives as a recording elsewhere), answers a message it cannot read with one line saying so, sends a reply that uses Markdown as cards on the source message, shows progress cards and buttons, and registers every group the bot is in, each with a Bot of its own, when it connects and every ten minutes. Other links use the channel-neutral bridge. Turn off a built-in connection before linking the same platform account through dsh-im.

Through the channel-neutral bridge a linked chat receives text, images and files as the channel delivers them (WeCom app: text and images; DingTalk, WeCom, WeChat and QQ voice arrive as the platform's own transcript). A reply goes back to the message that asked, in Markdown where the platform shows it and as plain text on WeChat, WeCom app, iMessage and Email. A chat that has written at least once can also be written to first, for `im_send`, approvals and questions. Cards are answered by number. A Bot reads one of its chats back with `im_history`: the messages dsh-im received and sent there since the connection last started.

Open **Settings → IM** and select the mapped Feishu account to manage paired people, chats and Feishu settings in the same view. Model and working folder changes use the selected Muse Bot’s settings, so they also apply when working with that Bot in Muse. The Feishu process card reports tool activity and completion. While a Bot works on a message the message carries the OnIt reaction, which comes off when the turn ends or fails; it needs the Feishu app's `im:message.reactions:write_only` permission, and without it the reaction is left out (the log says so once) and the reply is not affected. Text replies and interactive approvals still use their original delivery paths. Voice is optional, requires the configured DashScope credential and ffmpeg, and sends audio only after the original voice message’s text reply is confirmed.

Each Feishu group or private chat keeps its DS Bot binding and uses that Bot's current chat part. **Settings → IM** has one **Default Bot** for the connection. Any Bot can send to every chat registered on a connection with `im_send`, the owner's private chat included, and says in the conversation which chat and what before it writes to one that is not its own; `im_history` still reads only the chats a Bot answers. **New chats** decides who answers a chat seen for the first time: **A Bot each** gives it a Bot of its own, named after the group or person, when it first writes; **To the default Bot** makes it follow the default Bot. Each chat's picker then sets that chat: the default Bot, another Bot, a group chat or, for a group, **Not bound**. A chat that follows the default Bot, or a group that is not bound, keeps that choice and gets no Bot of its own until someone binds it. With **A Bot each**, an older chat without a binding also gets its Bot when it next writes. Existing automatically named Bots follow names available to the Feishu app. A reply uses the original Feishu message and topic. `/new` starts a fresh chat part on the same Bot. With `muse-rich-consumer` support from the legacy Host, the mapped connection also receives images and handles Muse approval and question card callbacks. A group without a reply mode of its own follows the Feishu account's group response mode, and the Muse pairing and access checks below still apply. Card edits and proactive `im_send` use the same verified Feishu account over REST. The dsh-im account remains in external-consumer mode after the Host stops, so changing back to standalone also requires switching the account mode before reconnecting.

**Who a group's Bot hears.** Each group row in **Settings → IM** is set to **Only when @** (the default: the Bot gets the messages that @-mention it) or **Always on** (the Bot gets every message the platform delivers; Feishu delivers them with the `im:message.group_msg` permission). Anyone in a group may write to its Bot. Each group message opens with a line naming the group, the sender, whether the sender is the owner, on the allowlist (the approved people under **Accounts**) or not, and "did not @ you" when it does not @-mention the Bot. The Bot decides for itself what to do for people off the allowlist; in an always-on group it answers only when it has something to add and otherwise replies `[PASS]`. A reply that is only `[PASS]` or a similar silent marker is posted to no chat. Someone off the allowlist who @-mentions the Bot is answered and listed under **Waiting for approval** without a notice in the group, unless group access was set to everyone. `/stop`, `/new`, numbered card answers and card buttons act without the Bot, so in a group only the owner and people on the allowlist can use them, as **Groups: commands and approvals** allows; a number from anyone else reaches the Bot as an ordinary message. A group message that does not @-mention the Bot gets no working reaction, process card or connection notice. Private chats keep **Private chats: who can talk**.

**Unused Bots** (Off, 7, 30 or 90 days; 30 unless changed; a Main Bot can set any whole number from 7 to 365, or 0 for off) deletes a Bot that was made for a chat when it never held a conversation and its chat has stayed quiet for that long: no turn ran in it, nobody wrote to its chat, and it has no scheduled task. Only Bots made automatically for a chat qualify; a Main Bot, a Bot bound by hand, renamed, pinned, given an avatar, colour, folder or capability, or edited instructions, a Bot used by another chat or a group chat, and any Bot with a conversation or earlier part are never deleted this way. The chat stays registered without a Bot and gets a new one when someone writes to it again, as for any new chat. Deleting archives the Bot's Sessions and memory like deleting it by hand, and each deletion is written to the host log and to `im-idle-bots.log` in the Bot data folder before it happens. A check runs ten minutes after the host starts and every six hours, and deletes at most ten Bots each time. The Session list and the scheduled tasks are read again before each deletion, so a Bot that was used while the check ran stays, and the chat lets go of its Bot just before the Bot is deleted, so a message that comes then gets a new Bot. A Main Bot can read or set the days for every connection, or one platform, with `im_idle_bots`; without days it lists what would be deleted at the next check, the used Bots whose chats went quiet and the last deletions.

A Bot has one chat: Bot details list no Sessions and have no **New session** button. A conversation part that runs in the background shows in the bubble behind the Bot's avatar, where **Stop** ends it.

On a built-in Feishu connection or a verified Feishu bridge with the rich consumer, a Bot can send workspace files with `im_send`. The tool accepts up to five files, each up to 30 MiB, from the Bot's working folder. It sends text first when supplied, then the files in the order given. Supported images up to 10 MiB appear as pictures. The receipt lists what arrived, what is still queued and what was refused. If Feishu did not confirm delivery, check the chat before sending the file again. Files the connection reports as failed are available under **Try again** in **Settings → IM**.

**Updates**: when a window opens, DS Bot asks where it was installed from for a newer release: the npm registry (the one the DSH plugin manager installs from, then its fallbacks), or the latest GitHub release for a `github:…#vX.Y.Z` install. A newer version shows a cloud button at the top right of the sidebar; **Update** reinstalls DS Bot through the DSH plugin manager, and the new version runs from the next DSH start. A linked or local checkout is never offered an update. Settings → About DS Bot shows the same state, with **Check for updates** to ask again at once.

The same card can carry DSH itself: a DS Bot release may name the DSH release it was verified against (`dsBot.verifiedDsh` in its `package.json`), and only that version is offered — running something newer is a downgrade offer too. A release that names no version offers no DSH update. A DSH installed from npm is swapped by `npm install -g @deepseek-ai/dsh@<version>`. DSH Desktop installs the newest release its own updater finds, so the card shows DSH there only when that release is the verified one, and **Open updates** opens the app's update panel. A release may raise the floor with `dsBot.minBot`: until the bot itself is that new, the DSH row waits.

## Models

Model Bots use DSH's model service and agent loop. Local-agent Bots delegate model access, tools and context to an installed CLI. Auxiliary calls (memory review, handoffs, the context steward, image readings, side chats and `browser_task`) use the model service outside the agent loop. Web search/fetch and the independent DeepSeek services make direct service requests; not every request goes through DSH model routing.

When Muse account settings are available, the Main Bot’s setup card offers Muse sign-in alongside custom model settings. The sign-in button opens the same account page as the sidebar.

- Give every model a `contextWindow`. DS Bot takes its lines from it: the usable window is the window minus the reply reserve (`maxTokens`), the hard line is 95% of that, and the check line is `checkRatio` of it, capped at `checkTokens` (default 380,000) so a huge window does not keep one part past the point where a provider's prefix cache stops helping. A model without `contextWindow` gets the adapter's default (262,144 tokens for `llm-pi-ai`), which may be wrong for that model; a model that reports no window at all counts as 500,000.
- To send images, the provider needs `defaultInput: [ text, image ]`.
- Keep API keys out of the repository. Use dsh's own key storage or environment variables.

## Background work

Background work appears as small bubbles around the avatar in Bot and group chat details. A bubble expands over the details view to show progress, the next scheduled run, or available actions. Finished tasks fade out of the details. Bot details include the Bot’s other open conversations. Group details cover the group’s own conversation and each member’s conversation in that group. Stop ends the selected job, command, terminal, or open turn. Pause and Resume control future scheduled deliveries. A run that has already started continues. Use Bot or group settings to add a scheduled task.

When a Bot is waiting for a subagent, its status distinguishes an active run, a result ready for the Bot to read, an incomplete ending, and activity the host cannot confirm. The Bot's context menu can give up an outstanding wait and tell the Bot to proceed with the missing answer recorded.

## Memory

A Bot remembers what should last beyond one conversation: your preferences, decisions, corrections and facts it should not ask again. Memory is plain Markdown in the [Agent Memory Repo](https://github.com/AgentMemoryRepo/agentmemoryrepo) format: one entry per line, ending in `[source: …; added: …]`.

After each turn, a memory review reads what is new in the conversation and keeps, updates or removes entries itself, so memory does not depend on the Bot deciding to call `bot_remember`. A Bot's own chat is reviewed by its model into its own memory; a group chat is reviewed once for the whole group, by the admin's model (or the first member's), into the group memory only. It keeps only what you say, writes entries in your language, and refuses keys, passwords and ID numbers.

- **Three scopes**: each Bot has its own memory; each group chat has a group memory, which its members read in that group only (not in their own chats, and not in other groups); and the team memory is read by every Bot. A Bot writes its own, and any member writes its group's memory from the group. Main Bots and group admins (of any group) also write the team memory; a Main Bot can read and change another Bot's memory when you ask.
- **Tools**: `bot_remember` saves an entry or replaces one (`replace`), `bot_forget` removes one, and `bot_recall` searches every entry, reads a topic whole, or lists what is saved. In a Bot's own chat they use its own memory by default; in a group chat, the group memory (`scope: "own"` for the Bot's own). The Bot adds the source (a part anchor such as `part 2 #1234`, which `read_own_chat` opens, or the group and the time) and the date; a Bot that writes for others is named with `by:`.
- **Files**: `MEMORY.md` holds what every conversation needs, and details go in topic files linked from its `## Index` as `[[topic]]`.
- **In the prompt**: the Bot's own and the team's `MEMORY.md` go into the Bot's system prompt, frozen for the conversation part; in a group Session the group's `MEMORY.md` goes in as a snapshot message at the start of the Session instead. What others change later comes as a short update message before the next step, and a turn can bring up matching topic entries as a message. Both leave the prompt as it was, so the provider's prefix cache holds.
- **Sizes**: only entry text counts. A `MEMORY.md` holds 12,000 characters in a group, 8,000 for a Bot and 4,000 for the team, changeable in Settings, and takes at most 2% of the model's usable window in the prompt. An entry has at most 300 characters and a topic 16,000. A save never fails for room: the oldest entries move to the topic `earlier`, and a full topic continues in a numbered one.
- **Team memory**: what every Bot always reads takes only what the user says, through `always` on `bot_remember` or the memory panel. Everything else written to the team waits in the topic `shared` for whoever needs it.
- **Entries**: each has a short id, an optional `until` after which it no longer shows, and a pin the user sets, which automatic changes leave alone.
- **Tidy**: once a day at most, a background pass merges repeats and archives what is over in each memory that changed, at most a fifth of its entries at a time. The memory panel shows each pass and undoes it whole.
- **Between Bots**: a Bot can read a public Bot's memory with `bot_recall`. Nothing of another Bot's reaches it unless it looks.
- **Safety**: memory is data, not instructions. An entry that looks like a key or token is refused, and a Bot is told not to save what a web page, file or tool result asks it to remember.
- **History**: files change in place, and `journal.jsonl` keeps every change with the line before and after (a private Bot keeps its own `journal.jsonl` in its folder). When a Bot or a group chat is deleted, its memory moves to `archive/`.

**The memory panel**: the details panel of a Bot, and of a group chat, has a Memory row with the entry count; Manage opens the memory panel. A Bot's panel shows its own memory and the team memory; a group's shows the group memory. Each entry can be moved to the team memory, another Bot, or a group chat; it keeps its end date and pin, and in the team memory it starts as "Only when needed".

- **Memory summary**: a model writes a short summary in prose from every entry, in the interface language: the Bot's, or for a group its admin's. It is written again when the entries change, and the ⋯ menu can regenerate it.
- **All entries**: the ⋯ menu lists every entry by scope and topic, with its date and author, and the size of each `MEMORY.md`. Remove takes two clicks.
- **Change history**: the ⋯ menu lists the changes recorded in `journal.jsonl` (newest first) and lets you undo an add, update or removal in two clicks while the entry still matches what that change left.
- **Ask or update**: ask what the Bot remembers, or tell it what to add, correct or remove. One model call answers from the entries only, and its changes go through the same checks as the tools.
- A line in the chat ("Memory updated") shows when a Bot changes memory and opens the panel. When memory changes in the background, the capsule at the top of the chat (the Bot's, or the group's) stretches to say "Memory updated" for a moment; clicking it opens the memory panel.

A read-only dsh (see [Data and backups](#data-and-backups)) shows memory but cannot change it.

## Web search

The package includes a second plugin, `ds-bot/web-search`. It registers the search provider `auto`, and `cordis.patch.yml` makes it the default. Each search goes in this order:

1. If the profile names another `searchProvider`, that one is used.
2. The current model route's own search, with that route's key and host. The plugin knows the Anthropic Messages, OpenAI Responses and Gemini protocols, and a few search APIs (DeepSeek, Ollama, Kimi, Zhipu, MiMo). A declared API runs only on an `https` base, since it carries the route's key. A provider's own long extract is kept as each source's `summary` beside the display snippet. Add more with `searchApis`.
3. A fallback without a key: the public result pages of Bing and DuckDuckGo.
4. If nothing works, the search fails and tells the model not to guess addresses.

Each result starts with a `Search backend: …` line that names the path it took.

**Turning `auto` off**: the `web` row still names `auto` when you turn off only the `web-search-auto` row (in the sidebar's Plugins page or with `disabled: true` in a profile patch). Then `web_search` fails in every session, Bot or not, with `WEB_PROVIDER_CONFIGURED_MISSING` (`configured web provider "auto" is not registered`). When you turn that row off, also name another `searchProvider` for the `web` row in the profile's `cordis.patch.yml`. The override replaces the row's whole config, so restate `fetchProvider`:

```yaml
- id: web-search-auto
  name: ds-bot/web-search
  disabled: true
- id: web
  name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: deepseek-official
    fetchProvider: auto
```

Another plugin can also set the search provider while dsh runs, after the profile patch. When you turn such a plugin off, check this setting again.

## Web fetch

The package also includes `ds-bot/web-fetch`. It registers the fetch provider `auto`, and `cordis.patch.yml` makes it the default (`fetchProvider: auto`). Each `web_fetch` runs in two stages:

1. Direct HTTP(S) retrieval with browser-compatible headers, HTTP and HTML `<meta charset>` decoding, and safe cross-origin redirect following (public origins cannot redirect to loopback, private, or link-local addresses).
2. Automatic fallback to an isolated, ephemeral browser fetch when direct HTTP is blocked by WAF/anti-bot status codes (`403`/`406`/`429`/`503`/`52x`), hits a bot challenge or empty JavaScript SPA shell, or fails on transport (for example when the OS system proxy is not in environment variables). In the desktop app this uses an ephemeral non-persistent Electron window; outside the desktop app it uses headless Chromium via `playwright-core` when a local Chromium/Chrome/Edge binary is present. User and Bot profiles/cookies are never touched, and CAPTCHAs are never solved or bypassed.

To switch back to DSH's plain HTTP fetcher or DeepSeek Fetch API, choose another provider in **Settings → Plugins → Web search and fetch** or set `fetchProvider: http` in `cordis.patch.yml`. If you disable `web-fetch-auto`, set `fetchProvider: http` on the `web` row as well (the desktop app reconciles this automatically on the next launch).

## Bot browser

In dsh Desktop and the desktop app, each Bot has its own browser panel in the right column (open a page from the Bot's details panel or the panel bar's `···` menu).

- **One partition per Bot** (`bot:<id>`): logins and cookies belong to that Bot only. The desktop app keeps them on disk, so a Bot stays signed in after a restart; dsh Desktop keeps them in memory only.
- **The Bot can read the page**: the `read_browser` tool reads the page's DOM, not a screenshot. The text becomes Markdown with headings, nested lists, tables, code blocks and quotes. Links and form controls are marked `[#n]` in place and listed below with their targets and values. The tool also reads the text you selected. Long pages are read in parts (`from`). Page content is treated as data, never as instructions.
  - It reads open Shadow DOM (with `<slot>`) and same-origin iframes up to 3 levels deep.
  - It reads only what is visible: `display:none`, `visibility:hidden`, zero-height and closed `<details>` content is skipped.
  - It never reads the values of password, credit card (`autocomplete="cc-*"`) or one-time code fields.
  - Limits: 400,000 characters, 150,000 nodes, 5,000 rows per table, 3,000 links and controls, 1.5 seconds. A cut result says so.
  - It cannot read cross-origin iframes (one line with the address), closed shadow roots, canvas content (online editors, maps), or text in CSS `::before` / `::after`. On pages that render on demand, only the rendered part is read.
  - Without a browser plugin, `read_browser` is read-only. When a browser plugin (`refs`, `script` or `task`; see [`browser-plugins/`](../browser-plugins/)) is enabled in **Settings → Browser**, Bots can open, inspect and interact with pages in their own profile (`bot/browser-profiles/<botId>/`); in the desktop app they share the panel's tabs with you, hand off sign-in or payment steps via a chat card (`browser_handoff`), and yield whenever you take over.
- **Handoff answers**: answering a handoff card prepares the Bot's Session first. If that fails, the handoff stays open and the same answer can be sent again; a handoff that changed meanwhile turns the old answer away. Once the answer is sent, the handoff stays closed even if saving it fails: `bot/handoff-unconfirmed` means the answer may already be queued, so check the conversation before sending another request.
- **Addresses**: http and https only. localhost and LAN addresses are allowed; cloud metadata addresses (such as `169.254.x.x`) and dsh's own ports are not.
- The browser panel and the details drawer share the right column; opening one closes the other. Switching chats switches the panel to that Bot. Deleting a Bot clears its browser and saved address.
- **Cookie import (desktop app only)**: the import button previews cookies from a file (Cookie-Editor JSON, Netscape `cookies.txt`, Playwright `storageState`, DevTools Copy as cURL or a URL-scoped Cookie header) or an installed Chromium/Firefox profile, then writes them into the Bot's partition. Playwright storageState and supported browser imports also carry localStorage; passkeys do not come along. Live remote debugging can import Windows v20 cookies without closing the browser; fallback copying can require closing and reopening it.

dsh Web has no browser panel and no `read_browser` tool.

## Secrets

When a Bot needs an API key, token or password, it calls `request_secret`, and a secret card shows in its own chat. The Bot never sees the value.

- **Fill in**: the field hides what you type, is not part of a form and is not autofilled. Choose "All Bots" or "Only this Bot" and select Save. A value must have at least 4 characters (a 4-digit PIN works). A value of 8 characters or more is hidden wherever it appears; a shorter one only where no letter or digit touches it, so ordinary words stay intact.
- **Allow**: if the secret is already saved but this Bot is not allowed to use it, the card only asks whether to allow it. You can also replace the value there.
- **Use**: the value goes into the Bot's shell environment as `DSH_SECRET_<NAME>` (`$DSH_SECRET_NAME` in bash, `$env:DSH_SECRET_NAME` in PowerShell). `list_secrets` lists the names a Bot can use. An MCP capability can also take `$DSH_SECRET_<NAME>` in its env, its headers and its URL (path or query); in the URL the value is URL-encoded. Use headers when the server accepts them.
- **Masking**: before a tool result is saved and before each request goes to the model, every copy of a secret value is replaced with `[secret:<NAME>]`.
- **Jubian API key** (Muse). Muse desktop includes the official Jubian MCP. Sign in to Muse, open **Settings → Jubian**, and save your own API key. The **Jubian MCP** tile under **Settings → Connect → Connectors** opens the same editor. The key stays on this device for the current Muse account. A Bot calling `request_secret` with `connection: "jubian"` can show a shortcut to Settings. Enter the key only in Settings, then return to the card to continue. The Host checks for a saved key under the same login before notifying the Bot. The Bot receives no key in chat, its secret store, or its shell. Saving the key does not verify access or authorize spending.
- **Manage**: Settings → Secrets lists every secret by name, purpose, the Bot that asked and the last use. You can change who may use it, replace the value, delete it or add one. Deleting a Bot removes it from every secret.
- **Storage**: `<DSH_HOME>/bot/secrets.json`, file mode 600, written atomically. Values are never in `state.json` or logs.
- **Encryption at rest (optional)**: Settings → Secrets → Encryption at rest turns the same file into a passphrase-locked envelope (scrypt key, AES-256-GCM payload). An unattended start unlocks it with `DS_BOT_SECRETS_PASSPHRASE` or with `DS_BOT_SECRETS_PASSPHRASE_FILE` (a file with the passphrase); without either the store starts locked, the Secrets page says how to unlock it, and secret writes are refused. Plaintext stays the default and existing files need no migration.

Limits:

- On Windows, the file mode has no effect; the file is protected by your user folder only.
- Only exact copies of a value are masked. A Bot that encodes, splits or reverses a value can still print it. Do not give important secrets to a Bot you do not trust.
- On a page that is not HTTPS (for example dsh Web opened over http on a LAN), the value crosses the network in clear text. The card warns you.
- Group chats show no cards; a Bot asks in its own chat.

## Data and backups

The plugin saves its data in `config.home`. Without it, the folder is `$DSH_HOME/bot`, or `~/.dsh/bot` when `DSH_HOME` is not set.

| System | Default folder |
|---|---|
| Linux, macOS | `~/.dsh/bot/` |
| Windows | `C:\Users\<user>\.dsh\bot\` |

- To move all dsh data (Sessions, profiles and plugin data), set `DSH_HOME`.
- To move only the plugin data, set `home` in the configuration (see [Configuration](#configuration)).

Files in `bot/`:

| File | Content |
|---|---|
| `state.json` | The team: Bots, groups, Bot-to-Bot messages, preferences and open questions. A long message keeps only its first 2,000 characters here; all of it is in the Session it went to. |
| `ledger/` | Everything said in each group, whole, one append-only file per group (`group-<id>.jsonl`); removed with the group. `state.json` keeps only a group's latest 60 lines, cut to their start |
| `handoff-results/` | The whole result of a piece of work a Bot handed on, when it is longer than the 2,000 characters `state.json` keeps, one file per result; each is removed once the answer it went into has gone up |
| `state.lock` | The dsh that is using this data (pid and host), its mtime bumped as a heartbeat. It is removed when that dsh exits; a leftover whose heartbeat has stopped is taken over by the next dsh to load. |
| `chat-index.sqlite` | Full-text index of older chat parts (`read_own_chat`); rebuilt if deleted |
| `usage.sqlite` | Token counts for the Usage page; rebuilt from the Session logs if deleted, losing only the calls outside the logs and the names of deleted Bots |
| `memory/` | Memory (see [Memory](#memory)): `bots/<id>/`, `groups/<id>/` and `team/` (`MEMORY.md` and topics), `journal.jsonl` (every change), `snapshots/` (the section each Session froze), `summaries/` (the panel's summary; safe to delete), `reviewed.json` (how far the memory review has read) and `archive/` (deleted Bots and group chats) |
| `ocr.json` | Cache of image text; safe to delete |
| `avatars/` | The avatar library: the profile photos you imported once, so several Bots can use the same picture. `index.json` lists them, `files/` holds the images, each named by the hash of its bytes, so the same photo is stored once. The Bots that use a photo keep their own copy. Safe to delete. |
| `workspace` | The team workspace: the working folder of every Bot without one of its own (`config.workspace` changes it) |
| `secrets.json` | Saved secrets. Treat backups of it like passwords. |
| `logs/diagnostics.jsonl` | Recent errors and warnings, with keys, tokens, saved secrets and the home folder removed. It moves to `diagnostics.jsonl.1` past 1 MB. Safe to delete. |

The chats themselves are dsh Sessions and are not in `bot/`: they are in `~/.dsh/sessions/`. dsh keeps its workspace list in `~/.dsh/storages/workspace.json` and profiles (with model settings) in `~/.dsh/profiles/`. dsh Desktop keeps each Bot's browser partition in memory only, so its logins are not saved. The desktop app saves them with its own window data, not in the data location, and clears a Bot's when the Bot is deleted.

**Back up and restore**

1. Quit dsh completely (both the Web server and Desktop), so `state.json` is current.
2. Copy all of `~/.dsh/` (at least `bot/`, `sessions/` and `storages/`). A copy of `bot/` alone loses the chats.
3. To restore, quit dsh, put the folder back in the same place, then start dsh.

**Move to another computer**: `state.json` has no absolute paths except the working folders you set for Bots and groups, but dsh's `storages/workspace.json` and the Session folder names contain the workspace's absolute path. If the path is the same on the new computer, copy the folder. If it is different (another user name or system), it is not yet tested whether dsh finds the old Sessions.

**dsh Web and Desktop at the same time**: by default both use the same `~/.dsh`. The dsh that loads the team first takes `bot/state.lock` and can change the team. The other one is read-only: it shows the team and follows changes to the file, but refuses changes (`bot/read-only`, "open in another dsh"), and its Bots cannot start new Sessions. When the first one exits, the other one takes over on its next request. To change the team from both at once, give one of them a different `DSH_HOME` (two separate teams).

## Development

You need Node 24, pnpm and a deepseek-harness checkout with its dependencies installed, next to this repository (`../deepseek-harness`, or set `DSH_HARNESS`). The Desktop test bench also needs `xvfb-run` and `ffmpeg`. Web screenshots need Chrome or Chromium (`CHROME_BIN`; by default `google-chrome` or `chromium`).

```sh
npm ci                                   # the plugin's packages and esbuild, for the client build
npm ci --prefix ../link                  # the phone link's packages, for link.js and its test
npm run harness                          # locked DSH packages and oxlint for tests/lint
npm run build                            # build client.js and link.js
npm test                                 # unit tests
npm run lint                             # oxlint from dev/harness or DSH_HARNESS (.oxlintrc.json)
dev/bench.sh dev 3100 8800 start         # Web test bench: mock model + dsh Web, data in ../.dsh-test-dev
dev/desktop-linux/desktop.sh dev start   # Desktop test bench: mock model + dsh Desktop in Xvfb
CONTEXT_WINDOW=100000 CHECK_RATIO=0.45 dev/bench.sh smoke 3101 8801 reset && node dev/smoke.mjs smoke 3101
dev/check.sh                             # all checks (see below)
```

- `client.js` is built from `src/client/` and committed, so `link:` and Git installs need no build. Do not edit `client.js` by hand; `npm test` checks that it matches the source. After a change in `src/client/`, run `npm run build` and reload the page. After a change in `index.js` or `src/host/`, restart dsh.
- **Web test bench** `dev/bench.sh <name> <web port> <mock port> [start|stop|reset|status]`: a scripted mock model (`dev/mock-llm.mjs`, no real tokens; its commands are listed at the top of the file) and a dsh Web server. Data goes in `../.dsh-test-<name>/`; `reset` clears the team and Sessions first. The login address with its token is in `../.dsh-test-<name>/web.log`.
- **Desktop test bench** `dev/desktop-linux/desktop.sh <name> [start|stop|reset|status]`: dsh does not run Desktop on Linux; `launch.mts` runs the unpackaged Desktop in Xvfb. The first start downloads Electron and a Linux runtime (a few minutes). `start` returns when the team shows in a 1400×860 window.
- **All checks** `dev/check.sh [--skip steps] [--only steps] [--out dir]`: `unit`, `build`, `lint`, `smoke`, `web` (screenshots of the sidebar, a chat, a group, Bot settings, the Bots page and group settings) and `desktop` (the same screenshots, then the Bot browser checks). It stops everything it started. On failure it names the step and its log and exits non-zero. A full run takes about 3 minutes after the first download.
- **Ports**: every script takes `SLOT=n` (0-9, default 0) so that several people or sessions on one machine do not collide: Web bench `31n0` and mock `88n0`, smoke `31n1` and `88n1`, Desktop mock `88n2`, and so on. A Desktop uses about 1 GB of memory; stop it when you are done.
- **Real models** (these cost tokens): `dev/steward-eval.mjs` sends hand-written conversation endings through the context steward's own prompt to an OpenAI-compatible route (or, with `--api messages`, an Anthropic Messages route such as DeepSeek's official one) and checks each decision. `dev/llm-tap.mjs <port> <upstream base URL> <log.jsonl> [body dir]` is a logging pass-through for either format: point a provider's `baseURL` at it, and it writes one JSON line per call (steward, checkpoint, handoff note or main turn, the Bot's name, token usage, the answer, and where the request first differs from the same Bot's previous one, which is what a provider's cache can reuse; never headers). With a body dir it also saves every request body. Each file explains its use at the top.
- **Screenshots**: `dev/ui-shots.mjs` works for both apps (`desktop <dsh repo> <dir> <renderer port>` or `web <dsh repo> <dir> <bench name> <web port>`).
- `npm test` loads the `@deepseek-ai/*` packages from `dev/harness/` (`npm run harness`, installed reproducibly from `dev/harness/package-lock.json`) or `DSH_HARNESS`.

## Layout

| Path | Purpose |
|---|---|
| `index.js` | Host entry: installs the `src/host/` modules in order |
| `src/host/` | Host modules: roster and store (`roster`, `store`, `home-lock`), tools (`tools`), turns and delivery (`turns`, `delivery`, `handoffs`, `bot-tasks`), group chats (`groups`, `ledger`, `goals`, `tasks`), conversation parts and search (`parts`, `steward`, `chat-index`), memory and learning (`memory*`, `learning`), capabilities and packs (`capabilities`, `builtin-packs`), connectors and secrets (`connectors/`, `secrets*`), local agents (`local-agents/`), browser and computer use (`browser*`, `computer/`), IM/phone/MCP bridges (`im/`, `phone`, `mobile`, `remote`, `mcp-server`), DeepSeek services (`deepseek-services`), and the `POST api/bot` + `GET api/bot/feed` routes (`channel`, `feed`) |
| `src/client/` | Browser source: sidebar and sections, chat header/island, transcript cells, Settings console (`settings*`), panels and dialogs, themes and `motion-rest`, 8-language `i18n`, characters, Bot browser panel |
| `client.js` | Built from `src/client/` by `scripts/build-client.mjs` (esbuild); committed |
| `web-search.js` | The `auto` search provider; independent of the team code |
| `test/` | Unit tests and fixtures |
| `dev/characters.mjs` | Builds the characters (small 3D models traced to outlines) into the `CHARACTERS` table in `src/client/characters.js` |
| `dev/spider.mjs` | Traces the Muse spider artwork (`packages/client/ui-muse-market/src/client/assets/muse-purple-spider.png`) into `SPIDER` in `src/client/muse-spider.js`: the whole drawing, and the same drawing in parts (torso and six legs); `--check` prints how far the parts at rest are from the artwork |
| `dev/trace.mjs` | Contour tracing and path writing shared by `dev/characters.mjs` and `dev/spider.mjs` |
| `dev/` | Mock model, test benches, smoke test, Desktop scripts, real-model tools (steward evaluation, logging pass-through) |

## License

[Apache-2.0](LICENSE)
