# Tailormade Fork — ms-365-mcp-server

Fork of [softeria/ms-365-mcp-server](https://github.com/softeria/ms-365-mcp-server).

## Fork base

On 2026-12-06 the fork was rebuilt on top of `upstream/main` (`f52c15e`: MCP SDK v2, generated
client from a pinned Graph spec, beta client, security hardening). The old fork (`main` @
`ca8d260`, split from upstream at `7955255`) was not merged; its extras were brought over one
theme per commit on branch `rebase/upstream-2026-12`.

Rule for the rebuild: nothing the fork offered may be lost.
`docs/fork-tools-baseline-2026-12-06.json` lists all 443 tool names the old fork registered (org
mode, all tools on). `test/fork-tool-parity.test.ts` fails when one of them is no longer
registered. It is green: 443 of 443.

## Fork-only (not for upstream as is)

| What                                                         | Where                                              | Why fork-only                                                                                                                                                                                     |
| ------------------------------------------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get-archive-messages`                                       | `src/custom-tools.ts`                              | In-Place Archive through EWS with an app-only token (`EWS_CLIENT_ID`, `EWS_CLIENT_SECRET`, `EWS_TENANT_ID`). Graph cannot reach the archive.                                                      |
| `update-todo-cache`                                          | `src/custom-tools.ts`                              | Tailormade workflow: flagged To Do tasks joined with flagged mail, written to a JSON file in the working directory. Left out in HTTP mode. None of the three custom tools exists in `--app-mode`. |
| `beta-get`                                                   | `src/custom-tools.ts`                              | Debug: GET any path on `/beta`. Left out under `--user-fields` (it would pass any path through).                                                                                                  |
| 181 extra Graph endpoints                                    | end of `src/endpoints.json`                        | Teams, calendar, drive, mail, Excel, To Do, OneNote, Planner and more that upstream does not have. Candidates for upstream, see below.                                                            |
| `get-mail-attachment`, `download-onedrive-file-content`      | end of `src/endpoints.json`                        | Upstream replaced them with `download-bytes` / `get-mail-attachment-content` (#439). We use them, so they stay with the same input and output.                                                    |
| `list-excel-worksheet-tables`                                | end of `src/endpoints.json`                        | The old fork's `list-excel-tables` listed one worksheet; upstream's lists the whole workbook. This keeps the per-worksheet listing.                                                               |
| 34 old tool names                                            | `src/fork-aliases.json`, `src/lib/fork-aliases.ts` | Same Graph operation as an upstream tool under another name. Kept so existing prompts and skills keep working (table below).                                                                      |
| 60 llmTips on upstream tools that had none                   | `src/endpoints.json`                               | Our tips, where upstream gives no tip. Where upstream has its own tip, upstream's is kept.                                                                                                        |
| `--with-deprecated` in the generator                         | `bin/modules/generate-mcp-tools.mjs`               | Keeps `list-used-files` and `list-shared-insights` (Graph marks them deprecated, data until January 2028).                                                                                        |
| `Prefer: IdType="ImmutableId"` on every request              | `src/graph-client.ts` (`performRequest`)           | Default Outlook IDs can contain `/`, which Graph decodes in a path segment (400 RequestBroker--ParseUri). PR candidate, see below.                                                                |
| Loud pagination failure (`_paginationError`)                 | `src/graph-tools.ts` (fetchAllPages catch)         | Old fork a893fe3. Upstream logged the error and returned page one as if complete.                                                                                                                 |
| No silent account fallback with more than one account        | `src/auth.ts` (`getCurrentAccount`)                | Old fork a893fe3. A vanished selected account no longer becomes the first of several accounts (wrong mailbox).                                                                                    |
| Key Vault optional secrets: log real failures                | `src/secrets.ts`                                   | Old fork a893fe3. Only a 404 stays quiet.                                                                                                                                                         |
| Console logging (`-v`) to stderr                             | `src/logger.ts`                                    | Under stdio, stdout is the MCP protocol; upstream's console transport writes info to stdout.                                                                                                      |
| Old names hidden from discovery search                       | `src/graph-tools.ts` (`buildDiscoverySearchIndex`) | Under `--discovery`, `search-tools` shows an aliased tool once (upstream name); `execute-tool` still takes the old name.                                                                          |
| `CLAUDE.md`, `BACKLOG.md`, `STATUS.md`, `.claude/`, `tasks/` | repo root                                          | Tailormade dev context and CodingMachine workflow.                                                                                                                                                |

Scopes, so the server without `--org-mode` (how we run it) offers what the old fork offered
(`test/fork-tool-parity.test.ts` checks this too):

- Online meetings (`list-/get-/create-/update-/delete-online-meeting`), transcripts
  (`list-meeting-transcripts`, `get-meeting-transcript-content`), `get-schedule`,
  `list-relevant-people` (alias `list-people`) and `search-query`: upstream made them
  org-only (`workScopes`); here they have `scopes` again. `search-query` uses the old fork's
  personal set (Mail.Read, Calendars.Read, Files.Read.All, People.Read), so under
  `--allowed-scopes` it is no longer disabled for lack of Sites.Read.All
  (`test/or-group-scopes.test.ts` was changed for that, with a comment).
- `follow-site`, `list-followed-sites`, `unfollow-site`: `scopes: []` as in the old fork (no
  scope requested; the Sites scope has to be in the token already).
- 16 fork endpoints had the same list in `scopes` and `workScopes`; `workScopes` is dropped
  (upstream allows only one of the two).

The login without `--org-mode` now asks for two scopes the old fork did not: `Notes.Read` and
`Notes.ReadWrite` (upstream's OneNote tools use them; the old fork used the `.All` ones). Both
are user-consentable; the first login after the switch can ask for consent.

Field conversion for the 181 endpoints: the old fork's `useBeta` became upstream's
`apiVersion: "beta"`; `nonDestructive` on a POST query became `readOnly: true`. The fork-only
endpoints carry no `presets`: they are offered without `--preset` (the way we run the server),
not inside a preset.

## Alias mapping (old fork name → upstream name)

Each alias is a copy of its target: same Graph request, scopes, presets and apiVersion. Its
llmTip ends with "Same tool as <target>".

| Old fork name                         | Upstream name                                    |
| ------------------------------------- | ------------------------------------------------ |
| `add-channel-tab`                     | `create-channel-tab`                             |
| `add-event-attachment`                | `add-calendar-event-attachment`                  |
| `add-excel-table-row`                 | `add-excel-table-rows`                           |
| `clear-me-presence`                   | `clear-my-presence`                              |
| `clear-preferred-presence`            | `clear-my-user-preferred-presence`               |
| `create-drive-item-link`              | `create-drive-item-share-link`                   |
| `create-folder`                       | `create-onedrive-folder`                         |
| `create-sharepoint-site-list-item`    | `create-sharepoint-list-item`                    |
| `delete-sharepoint-site-list-item`    | `delete-sharepoint-list-item`                    |
| `dismiss-reminder`                    | `dismiss-calendar-event-reminder`                |
| `get-mail-mime-content`               | `get-mail-message-mime`                          |
| `get-site-onenote-page-content`       | `get-sharepoint-site-onenote-page-content`       |
| `list-associated-teams`               | `list-my-associated-teams`                       |
| `list-attendance-report-participants` | `list-meeting-attendance-records`                |
| `list-member-of`                      | `list-my-memberships`                            |
| `list-people`                         | `list-relevant-people`                           |
| `list-personal-apps`                  | `list-my-installed-teams-apps`                   |
| `list-planner-buckets`                | `list-plan-buckets`                              |
| `list-site-content-types`             | `list-sharepoint-site-content-types`             |
| `list-site-onenote-notebooks`         | `list-sharepoint-site-onenote-notebooks`         |
| `list-site-onenote-section-pages`     | `list-sharepoint-site-onenote-section-pages`     |
| `list-site-onenote-sections`          | `list-sharepoint-site-onenote-notebook-sections` |
| `list-trending-files`                 | `list-trending-insights`                         |
| `move-drive-item`                     | `move-rename-onedrive-item`                      |
| `preview-drive-item`                  | `create-drive-item-preview`                      |
| `remove-drive-item-permission`        | `delete-drive-item-permission`                   |
| `renew-subscription`                  | `update-subscription`                            |
| `send-me-activity-notification`       | `send-my-activity-notification`                  |
| `set-preferred-presence`              | `set-my-user-preferred-presence`                 |
| `set-status-message`                  | `set-my-status-message`                          |
| `snooze-reminder`                     | `snooze-calendar-event-reminder`                 |
| `update-onenote-page`                 | `update-onenote-page-content`                    |
| `update-profile-photo`                | `upload-my-profile-photo`                        |
| `update-sharepoint-site-list-item`    | `update-sharepoint-list-item`                    |

## Same name, upstream behaviour now

These six tools keep their name, but now do what upstream's tool does. Nothing is lost: the old
behaviour is reachable as noted.

| Tool                            | Old fork                                        | Now (upstream)                                        | Old behaviour still at                    |
| ------------------------------- | ----------------------------------------------- | ----------------------------------------------------- | ----------------------------------------- |
| `delete-mail-message`           | `DELETE /me/messages/{id}`                      | moves the message to `deleteditems`                   | `delete-mail-message-skip-deleted-items`  |
| `list-excel-tables`             | tables of one worksheet                         | all tables of the workbook                            | `list-excel-worksheet-tables` (fork-only) |
| `create-excel-table`            | `POST .../worksheets/{id}/tables`               | `POST .../worksheets/{id}/tables/add` (documented op) | same result                               |
| `format-excel-range`            | `.../range()/format` (no address: did not work) | `.../range(address='{address}')/format`               | fixed upstream                            |
| `get-sharepoint-site-by-path`   | `/sites/{id}/getByPath(path='{path}')`          | `/sites/{id}:/{path}`                                 | same result                               |
| `get-meeting-recording-content` | returned a download URL (`returnDownloadUrl`)   | returns the recording bytes (Graph gives no URL here) | upstream's test documents why             |

Also different from the old fork, on purpose (upstream's choice kept): tool titles are the
tool name instead of a sentence-case title; draft/snooze/dismiss tools carry
`destructiveHint: true` (the old fork's `nonDestructive` only changed that hint); upstream's
HTTP hardening (trust proxy, CORS default, issuer) replaces the old fork's own variant.

## Open decisions (Raoul)

| Question                                                      | Facts                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drop `list-chat-message-replies` and `reply-to-chat-message`? | Upstream removed both (a976fb3, #849/#850): Graph v1.0 answers 404 on GET and POST `/chats/{id}/messages/{id}/replies`; replies exist on channel messages only. They stay registered here until you decide; `test/endpoints-validation.test.ts` exempts them by name. |

## Upstream tests changed for the fork

Each change carries a `Fork (Tailormade)` comment.

| Test                                | Why                                                                                                                                                                               |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/endpoints-validation.test.ts` | The two chat-reply tools above are exempted by name.                                                                                                                              |
| `test/or-group-scopes.test.ts`      | `search-query` has the fork's personal scopes, so `--allowed-scopes` without Sites.Read.All keeps it.                                                                             |
| `test/discovery-search.test.ts`     | `search users` → `list-users` in top 15 (was 10: five fork search-folder tools); `download drive file` may rank `download-onedrive-file-content` first (also an out-of-band URL). |
| `test/endpoint-flags.test.ts`       | Two fork tools have a required `{name}` path param; only an optional `name` is the member filter.                                                                                 |
| `test/app-mode.test.ts`             | Aliases carry their target's `appScopes`.                                                                                                                                         |
| `test/read-only.test.ts`            | `get-schedule` has personal scopes again, so it is registered without `--org-mode`.                                                                                               |
| `test/auth-tools-filtering.test.ts` | Leaves the three custom tools out of the account-tool list.                                                                                                                       |
| `src/__tests__/graph-tools.test.ts` | One test added (pagination failure is reported).                                                                                                                                  |

## Candidates for an upstream PR (not opened)

Opening a PR is Raoul's decision. Our earlier PRs #259, #269 and #270 are **closed**; the
path-param and OData encoding fixes from #269 are upstream now (`b34bb57`).

| Candidate                        | Tools / file                                                                                                                     | Note                                                                                        |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| To Do attachments                | `list-/get-/create-/delete-todo-attachment`, `get-todo-checklist-item`, `get-/update-todo-linked-resource`, `get-todo-task-list` | Upstream has To Do tasks and checklist edits, not these.                                    |
| Event attachments                | `list-event-attachments`, `get-event-attachment`, `delete-event-attachment`                                                      | Upstream can add an event attachment, not list, read or delete one.                         |
| Excel sessions                   | `create-excel-session`, `close-excel-session`                                                                                    | `workbook-session-id` header handling would need a look first.                              |
| ImmutableId                      | `src/graph-client.ts`                                                                                                            | The problem still exists upstream: no `IdType` anywhere in its `src/`. Better as an opt-in. |
| Pagination / account / Key Vault | a893fe3 ports above                                                                                                              | Small, each with a test (Key Vault has none yet).                                           |
| Console logging to stderr        | `src/logger.ts`                                                                                                                  | A real stdio bug with `-v`.                                                                 |

## Upstream synchronisation

```bash
git fetch upstream
git log HEAD..upstream/main     # new upstream commits
git log upstream/main..HEAD     # our commits on top of upstream
```

After a sync: `npm run generate`, then `npx vitest run test/fork-tool-parity.test.ts` before
anything else. A failing alias also shows up as an error in the server log
(`fork-aliases.json: ... left out`).

**Last sync:** 2026-12-06 — rebuilt on upstream `f52c15e`.

## Known test failures on Windows (also on plain upstream)

Symlink tests need a privilege Windows does not give by default (`EPERM`): three in
`test/upload-dirs.test.ts`, one in `src/__tests__/graph-tools.test.ts` (and its copy under
`dist/__tests__` after a build). `test/log-privacy.test.ts` fails the same way on plain
upstream here (the stack trace has no test-file frame). These are environment failures, not
fork changes.
