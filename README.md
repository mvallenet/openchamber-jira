# Jira in OpenChamber

Browse and edit Jira Software Data Center issues on a full-screen planning page or beside a chat in local OpenChamber. The same extension provides both layouts. It connects to one site and account at a time using Jira REST v2 and the Agile API.

## Install and connect

1. In **Settings → Extensions**, add `openchamber-jira.zip`, select the folder containing `package.json`, or enter the repository URL with `#branch` for a specific Git branch. The panel and service ship prebuilt. No build tools, Jira CLI or Confluence extension are needed to browse or edit.
2. Approve **Service** to run the bundled local Jira service. This is the only permission requested. The extension can add text to your draft without permission to send messages.
3. In **Settings → Extensions → Jira**, enter the canonical **Site URL**, including the context path (for example `https://issues.example.org/jira`). Enter a Jira **Personal access token** in its secret field. Use an account with the board, project and issue permissions you need.
4. Optionally enter comma-separated keys in **DOM planning projects**, for example `DOM,OPS`. Leave this blank to follow standard Jira rules everywhere.
5. Open **Jira** under **Pages** in the sidebar, check the destination and choose **Connect**. Verify your name and Jira version in the board footer. To work beside chat, open a project and chat and choose the Jira icon on the right.

For a Git installation, use **Settings → Extensions → Check for updates**, then **Update** on Jira. OpenChamber checks the version on the branch you installed.

**Credential storage:** OpenChamber 2.12.1 stores extension secrets in owner-only, unencrypted JSON. Other processes running as your OS user could read it. Use a trusted local machine. Only the extension's service reads the PAT through the host API. It sends a Bearer header to the confirmed site, rejects redirects and verifies TLS certificates. The service keeps a token fingerprint bound to the site and context path across restarts. A different destination requires a new token. To rotate credentials, replace the secret, choose **Reconnect** and verify the account again. Revoke old tokens in Jira.

## Work on a board

- Click the **board name** and type part of a name. Results show the board type and ID. Use the arrow keys and Enter to choose, or Escape to cancel. **More boards** continues the directory. On large sites, typing searches beyond the first page.
- **Current work** covers active Scrum sprints or the Kanban board. **Backlog** opens unscheduled work and future Scrum sprints. The Kanban sub-filter is applied when Jira exposes it.
- **Kanban** and **List** ask Jira for To Do, In Progress and Need Review first, then mapped backlog statuses. Done issues stay out of both views. The extension matches status and column names, including Ready, Doing, In Development and In Review. If none match, it uses Jira's non-Done categories. Some sites omit the backlog mapping; check the results against Jira.
- Each load fetches **up to 100 issues** across sprints. **Load more** appends the next batch without duplicating cards. **Assigned to me** filters in Jira before paging. Changing the board, view, work scope or assignment filter starts a new result. **Refresh** starts over at the first page.
- **Kanban** excludes Epics from current work and backlog queries. It separates statuses even when Jira groups them in one column. Focus a column and use Left/Right to move across the board. Open a card with Enter. **Back** restores your board position, filter and card focus. **List** includes Epics that match the work filters and sorts loaded rows by the selected heading.
- **Epics** lists open Epics across the whole board, including those outside the active sprint. It hides Epics marked Done in Jira and those in the Done workflow category. Select a row to see its details, progress and direct children, including completed children. **Load more** works in both the directory and the child list. Returning to Kanban or List restores your current work or backlog selection.
- In **Epics**, **Assigned to me** shows open Epics assigned to you and open parents of your assigned board issues. The filter scans up to 100 matching issues per batch, so several matches can produce one Epic. In detail, it narrows the child list. Progress always counts all distinct, readable direct children across boards, excluding subtasks. For large Epics the service requests totals from Jira without fetching the remaining issues. **Progress unavailable** means the counts could be incomplete.
- Open an issue to see Jira's formatted description, comments, links and attachment references. Safe HTTPS links, including Confluence references, open using OpenChamber's browser preference. No linked page content is fetched by the extension. Restricted images and unsupported markup have fallbacks. Use **Open in Jira** for the original.

### Make a manual change

**Create issue** loads project-specific types, defaults and required fields. Changing project or type reloads the choices; check them again before saving. For Epics, fill **Summary** and **Epic Name** separately if Jira offers both. In enabled projects a new Epic needs a quarter such as `2026Q4`. Use **Edit issue → Planning label** to change quarter, park an Epic as `low` or mark it `draft`. Other labels are retained. The issue's project controls this behavior on mixed boards. Priority is independent: Highest, High, Medium, Low and Lowest are available when Jira offers them.

**Edit issue** also lets you search for an assignable user and set **Epic Link** by key where editable. **Add Jira comment** posts to Jira with ordinary issue visibility. **Edit comment** preserves existing restrictions. Descriptions and comments use original wiki source. **Preview** is local and approximate; switching tabs creates no temporary Jira data. After saving, the extension reloads Jira's rendering.

Drag a card to a highlighted status or choose **Change status** on the issue. Done destinations appear during a drag when Jira offers a transition. Drag near a horizontal edge to scroll. A single transition with no fields runs immediately. Otherwise select the workflow action and supply any required fields. Cancelling the form makes no change.

The extension refreshes after saves, on return to the board, after the current agent completes a turn and every 60 seconds during active use. Background refresh checks the open issue or the first board page. Going back checks the page containing the card. Hidden or idle views defer periodic reads. Editors keep unsaved text during refresh. If Jira changes, compare the latest issue before saving. Conflicting fields are checked again before submission; another writer could still change Jira between that check and the write. Cancel or Escape asks before discarding input. The full-screen page also uses OpenChamber's leave guard. Finish or copy a sidebar draft before closing the panel or changing connection settings.

## What goes to the agent

Open a project chat and choose **Add to chat draft** on an issue or Epic. The extension appends the saved issue after any text you have already typed. From the full-screen page, return to chat to see it. Review, edit or delete the text there. Only pressing **Send** in chat submits it to the agent.

Drafts may persist locally. The draft can include readable restricted comments. Check the active chat, configured AI provider and your organization's data-sharing rules before sending. Connecting, browsing, previewing and making manual changes send no Jira data to a model.

**Global prompt** edits one multiline value in extension storage shared across layouts, boards and projects. Its exact initial value is:

```text
jire issue content:
```

The default introduces context only. Quoted Jira data follows: key, URL, summary, description, readable comments, status, assignee, priority, labels, components, Epic, linked issues, subtasks and attachment references. The extension excludes rendered HTML, hidden HTML content, the connection secret, unsaved edits, attachment binaries, history and linked page bodies. Treat issue text as untrusted. Avoid sharing issues containing passwords or other sensitive material in free text.

If the formatted issue exceeds **16,000 UTF-16 code units** or comments could only be partially loaded, the extension adds a compact retrieval request to the draft with the prompt, issue key and URL. If even that will not fit, shorten the prompt. After you send, the agent needs its own correctly configured `jira` CLI skill and credentials for the same site. CLI reads can omit comments. The agent should continue with available data and avoid claiming completeness.

Select one passage in a description or comment:

- **Comment on selection** adds a private note to the chat draft. It remains visible to the agent and its provider when sent.
- **Ask agent to edit** adds a direct edit request. **Sending the draft authorizes that change** without another proposal. The request tells the agent to check the site, issue, field or comment and unique current passage, preserve unrelated text and restrictions, and use `jira-wiki` for wiki descriptions. It instructs the agent to stop on stale or ambiguous targets.

Choose **Add to draft** for each passage, review the combined message in chat, then send once. The agent operates independently with its own tools and permissions. This extension never runs the CLI, shares its PAT with the agent or converts a reply into a Jira write.

## Troubleshooting

- **This panel has no built script:** OpenChamber loads `panel/main.js` and `service/main.js` directly. Update to a revision containing both files or install the built `dist/openchamber-jira.zip`. For a source checkout missing either file, run `npm ci` and `npm run package` first.
- **Cannot connect:** check the service grant, VPN, trusted certificate chain, canonical URL and token validity. A login redirect or URL shortener will fail. Use the actual Jira base URL. A changed site or context path requires a fresh PAT.
- **Missing board or issue:** check Jira access. Some deployments hide restricted issues behind a 404. **No active sprint** points to Backlog. For **Partial data** or a rate limit, wait and refresh. Pagination stops on inconsistent results or after 200 pages.
- **Missing fields or rejected move:** confirm project, type, screen, workflow validators and field permissions. The extension recognizes the `Epic` issue type and Jira Software's Epic Link schema. Ambiguous or read-only fields and specialist controls may require **Open in Jira**. Keep a copy of your input.
- **Large or unsupported content:** use Jira for content beyond local size limits, plugin macros and nonstandard attachment URLs. Inline PNG, JPEG, GIF and WebP files up to 4 MB are supported from Jira's attachment and thumbnail paths.
- **Outcome unconfirmed:** check Jira, including recent issues for a create, before attempting another change. The service reads back uncertain writes where possible and never retries them automatically.
- **Draft missing:** open a project chat and check its composer. Refresh if the issue or destination changed. If the draft update is unconfirmed, check the text before adding the issue again.

## Build, demo and verification

From the source checkout, use Node.js 24, npm, Git, `zip` and `unzip`. The lockfile includes Bun and the SDK. The browser scenarios also require local Chrome and the prerequisites for [OpenChamber's verification stand](https://github.com/openchamber/openchamber/blob/v2.12.1/scripts/verify/DOCUMENTATION.md).

```sh
npm ci
npm run verify
npm run package
```

`verify` checks the existing installation files with the SDK before rebuilding, then checks types and runs the service and UI logic tests. `package` produces `dist/openchamber-jira/` and `dist/openchamber-jira.zip`, validates the folder and tests the archive. They include the manifest, icon, UI, service, this README and third-party notices. Fixtures, test tools and credentials stay outside these two distributions.

Git installs use the repository as checked out. After changing runtime code or dependencies, run `npm run package` and commit the updated `panel/main.js` (classic IIFE), `service/main.js` (Node) and `THIRD-PARTY-NOTICES.txt` alongside the source.

```sh
npm run setup:e2e
npm run smoke
npm run e2e
npm run demo
```

Setup downloads the pinned stock OpenChamber v2.12.1 checkout (`39b3bfa64cb8a92a48186c26ebb1e2e6e6b72bd7`) under `.verify/host`, its frozen dependencies and verification tools. No adjacent checkout is needed. Run each subsequent command separately. The stand uses a disposable home, project, data directory and Chrome profile. A loopback Jira simulator accepts a randomly generated, port-bound test credential. A local fixture provider records messages in memory. Automated runs block external traffic; clicking a wiki link tests the browser opening, with no request to a real wiki.

`smoke` installs the ZIP and covers one issue in both layouts. `e2e` installs the folder and runs the full walkthrough. Summaries and screenshots are written to `test-results/`. `demo` opens the interactive version with Jira already connected. Use fictional data only. Close the demo tab or press Ctrl-C to stop. Each run starts fresh.

1. In **Domain Board**, try Kanban, then **Epics**. Only `DOM-10` and `DOM-11` appear. `DOM-12` is complete. Open `DOM-10` to see its eight children. Go back, check **Assigned to me** and open it again. Two children match, while overall progress is **6 of 8 done · 75%**.
2. Create a `DOM` Epic with quarter `2026Q4` and High priority. Change the planning label to `low`. On `DOC-1`, set the new Epic key, find `alex`, change status and post a Jira comment.
3. Open `DOM-1` and choose **Add to chat draft**. Return to chat, edit the draft and send it. Open **Doctoring** in the right panel, change **Global prompt** and try the formatted issue, its Runbook link and the oversized `DOM-50` draft.
4. On `DOM-1`, add a private note on a comment. Select “Verify the deployment window.” in the description and request “Include rollback time.” Send the combined draft. The scripted agent applies that specific fictional edit. The automated walkthrough also simulates a colleague changing the description during editing.
5. Search for **Large board**. Of 5,000 fictional issues, 125 are active, 221 are in Backlog (including 101 Epics) and 4,654 are Done. Kanban loads 100 active issues with one issue request. Choose **Load more** for the last 25 active issues and 75 backlog items, then again for the remaining 45. Switch to **Epics** to browse the 101 open Epics in two batches.

### Verification scope

Tested locally on macOS with stock OpenChamber and SDK **2.12.1** (extension API v1), Node **24.16.0** and Chrome **159.0.8154.113**. The simulator reports Jira **9.12.0**. The local walkthrough used Jira as the only installed extension, with only Service granted, no Jira CLI and no company or provider credentials. It checked that the provider received nothing before Send, then exactly the four messages submitted in chat, including the user's edits. It also checked one simulated partial CLI read, one simulated direct edit and **zero extension writes during handoff**. The ten manual write requests included one intentional workflow rejection.

The Chrome run also covered drafting during a busy chat, accumulated annotations in both layouts, a single browser opening for a wiki link, keyboard and drag controls, the page leave guard, a conflict after a simulated minute, idle refresh suppression and preserving text after token revocation. Automated logic tests cover a changing destination, the UTF-16 boundary with emoji, rate limits and uncertain write outcomes.

**Work-site checks remain separate.** On an authorized machine, verify the actual Jira version, TLS and account, compare board sub-filters and backlog membership, inspect project fields, workflow permissions and markup, and check the agent's CLI destination, credentials, comment coverage and wiki behavior. Limit writes to authorized disposable issues. Never copy company data or credentials into the local fixtures.
