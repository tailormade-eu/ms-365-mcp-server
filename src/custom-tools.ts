/**
 * Custom MCP tools — fork-only (Tailormade), NOT part of upstream softeria/ms-365-mcp-server.
 *
 * Compound/workflow tools that combine several requests or have custom output (a local
 * file write, EWS instead of Graph). Do NOT submit these upstream; upstream contributions
 * go via graph-tools.ts / endpoints.json.
 *
 * - get-archive-messages: In-Place Archive mailbox through EWS (app-only token).
 * - update-todo-cache: flagged To Do tasks joined with flagged mail, written to a JSON file.
 * - beta-get: GET any Graph path on the /beta surface (debugging).
 */

import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { writeFileSync } from 'fs';
import path from 'path';
import type GraphClient from './graph-client.js';
import type AuthManager from './auth.js';
import { withServedInputSchema } from './lib/body-schema-budget.js';
import { isUnalteredGraphPath } from './lib/attachment-tickets.js';
import logger from './logger.js';
import { getRequestTokens } from './request-context.js';

export interface CustomToolsOptions {
  authManager?: AuthManager;
  /** --enabled-tools regex, applied like to every other tool. */
  enabledTools?: string;
  /** --read-only: get-archive-messages and beta-get only read; update-todo-cache writes a local file only. */
  readOnly?: boolean;
  /** HTTP mode without local file tools: update-todo-cache writes the server's disk, so it is left out. */
  httpMode?: boolean;
  /** --app-mode: only application-permission tools exist there, so none of these. */
  appMode?: boolean;
  /** --user-fields: beta-get would pass any path through, so it is left out. */
  userFields?: string;
}

type TextResult = {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
};

function errorResult(message: string): TextResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ error: message }) }],
    isError: true,
  };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// The token the Graph tools would use: the account's own in local mode, else the
// request's bearer token (picked up by the graph client itself).
async function resolveAccessToken(
  authManager: AuthManager | undefined,
  account: string | undefined
): Promise<string | undefined> {
  if (authManager && !authManager.isOAuthModeEnabled() && !getRequestTokens()) {
    return authManager.getTokenForAccount(account);
  }
  return undefined;
}

async function fetchAllPages(
  graphClient: GraphClient,
  endpoint: string,
  accessToken: string | undefined,
  extraHeaders: Record<string, string> = {}
): Promise<unknown[]> {
  let items: unknown[] = [];
  let nextEndpoint: string | null = endpoint;

  while (nextEndpoint) {
    const result = (await graphClient.makeRequest(nextEndpoint, {
      accessToken,
      headers: extraHeaders,
    })) as Record<string, unknown>;

    if (Array.isArray(result?.value)) {
      items = items.concat(result.value);
    }

    const nextLink = result?.['@odata.nextLink'] as string | undefined;
    if (nextLink) {
      const url = new URL(nextLink);
      nextEndpoint = url.pathname.replace(/^\/v1\.0/, '') + url.search;
    } else {
      nextEndpoint = null;
    }
  }

  return items;
}

export function normalizeSubject(s: string | undefined): string {
  if (!s) return '';
  return s
    .replace(/^((Re|FW|Fwd|TR|AW):\s*)+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function registerCustomTools(
  server: McpServer,
  graphClient: GraphClient,
  options: CustomToolsOptions = {}
): void {
  const { authManager } = options;
  let enabledToolsRegex: RegExp | undefined;
  if (options.enabledTools) {
    try {
      enabledToolsRegex = new RegExp(options.enabledTools, 'i');
    } catch {
      // An invalid pattern is ignored (and logged by the Graph tools).
    }
  }
  // App mode serves only tools with application permissions (appScopes); these have none
  const wanted = (name: string) =>
    !options.appMode && (!enabledToolsRegex || enabledToolsRegex.test(name));

  // ── get-archive-messages ──────────────────────────────────────────────────
  if (wanted('get-archive-messages')) {
    server.registerTool(
      'get-archive-messages',
      {
        description: `Search or list messages in the In-Place Archive (Online Archive) mailbox.

Uses EWS (Exchange Web Services) — the only API that can access the In-Place Archive.
Graph API /me/mailFolders cannot reach archive mailboxes.

How it works:
1. Fetches an app-only EWS token (outlook.office365.com scope)
2. FindFolder(Shallow) on archivemsgfolderroot → real folder IDs
3. FindItem(Shallow) on all folders with optional subject Restriction

Returns: [{id, subject, from, received}]

⚠️ Requires env vars: EWS_CLIENT_ID, EWS_CLIENT_SECRET, EWS_TENANT_ID
⚠️ Azure app needs "full_access_as_app" on Office 365 Exchange Online (not just Graph)
💡 search filters on subject substring — not full-text body search`,
        inputSchema: withServedInputSchema(
          z.object({
            account: z
              .string()
              .describe('Mailbox email address to impersonate (e.g. user@example.com).'),
            search: z
              .string()
              .optional()
              .describe('Subject substring filter, e.g. "hoy.be". Optional.'),
            top: z.number().optional().describe('Max results per folder (default 25, max 999).'),
          }),
          'get-archive-messages'
        ),
        annotations: { title: 'get-archive-messages', readOnlyHint: true, openWorldHint: true },
      },
      async ({ account, search, top }) => {
        try {
          const clientId = process.env.EWS_CLIENT_ID;
          const clientSecret = process.env.EWS_CLIENT_SECRET;
          const tenantId = process.env.EWS_TENANT_ID;

          if (!clientId || !clientSecret || !tenantId) {
            return {
              content: [
                {
                  type: 'text' as const,
                  text: 'EWS credentials not configured. Set EWS_CLIENT_ID, EWS_CLIENT_SECRET, EWS_TENANT_ID environment variables.',
                },
              ],
              isError: true,
            };
          }

          const userEmail = escapeXml(account);
          const limit = top ?? 25;

          // EWS token — different scope from Graph
          const tokenBody = new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: clientId,
            client_secret: clientSecret,
            scope: 'https://outlook.office365.com/.default',
          });

          const tokenRes = await fetch(
            `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: tokenBody.toString(),
            }
          );
          if (!tokenRes.ok) throw new Error(`EWS token failed: ${await tokenRes.text()}`);
          const { access_token } = (await tokenRes.json()) as { access_token: string };

          const ewsHeaders = {
            Authorization: `Bearer ${access_token}`,
            'Content-Type': 'text/xml; charset=utf-8',
            'X-AnchorMailbox': userEmail,
          };

          const soapHeader = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"
               xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"
               xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages">
  <soap:Header>
    <t:RequestServerVersion Version="Exchange2013_SP1"/>
    <t:ExchangeImpersonation>
      <t:ConnectingSID>
        <t:PrimarySmtpAddress>${userEmail}</t:PrimarySmtpAddress>
      </t:ConnectingSID>
    </t:ExchangeImpersonation>
  </soap:Header>`;

          // Step 1: FindFolder (Shallow) on archivemsgfolderroot → real folder IDs
          const findFolderSoap = `${soapHeader}
  <soap:Body>
    <m:FindFolder Traversal="Shallow">
      <m:FolderShape><t:BaseShape>IdOnly</t:BaseShape></m:FolderShape>
      <m:ParentFolderIds>
        <t:DistinguishedFolderId Id="archivemsgfolderroot"/>
      </m:ParentFolderIds>
    </m:FindFolder>
  </soap:Body>
</soap:Envelope>`;

          const ffRes = await fetch('https://outlook.office365.com/EWS/Exchange.asmx', {
            method: 'POST',
            headers: {
              ...ewsHeaders,
              SOAPAction:
                '"http://schemas.microsoft.com/exchange/services/2006/messages/FindFolder"',
            },
            body: findFolderSoap,
          });
          const ffText = await ffRes.text();
          if (!ffRes.ok) throw new Error(`FindFolder failed (${ffRes.status}): ${ffText}`);

          const folderIds: string[] = [];
          const folderIdRegex = /<t:FolderId Id="([^"]+)"/g;
          let fm;
          while ((fm = folderIdRegex.exec(ffText)) !== null) {
            folderIds.push(fm[1]);
          }
          if (folderIds.length === 0)
            throw new Error(`No archive folders found. FindFolder response:\n${ffText}`);

          // Step 2: FindItem on the real folder IDs
          const restriction = search
            ? `<m:Restriction>
              <t:Contains ContainmentMode="Substring" ContainmentComparison="IgnoreCase">
                <t:FieldURI FieldURI="item:Subject"/>
                <t:Constant Value="${escapeXml(search)}"/>
              </t:Contains>
            </m:Restriction>`
            : '';

          const parentFolders = folderIds
            .map((id) => `<t:FolderId Id="${id}"/>`)
            .join('\n        ');

          const findItemSoap = `${soapHeader}
  <soap:Body>
    <m:FindItem Traversal="Shallow">
      <m:ItemShape>
        <t:BaseShape>IdOnly</t:BaseShape>
        <t:AdditionalProperties>
          <t:FieldURI FieldURI="item:Subject"/>
          <t:FieldURI FieldURI="item:DateTimeReceived"/>
          <t:FieldURI FieldURI="message:From"/>
        </t:AdditionalProperties>
      </m:ItemShape>
      <m:IndexedPageItemView MaxEntriesReturned="${limit}" Offset="0" BasePoint="Beginning"/>
      ${restriction}
      <m:ParentFolderIds>
        ${parentFolders}
      </m:ParentFolderIds>
    </m:FindItem>
  </soap:Body>
</soap:Envelope>`;

          const ewsRes = await fetch('https://outlook.office365.com/EWS/Exchange.asmx', {
            method: 'POST',
            headers: {
              ...ewsHeaders,
              SOAPAction: '"http://schemas.microsoft.com/exchange/services/2006/messages/FindItem"',
            },
            body: findItemSoap,
          });

          const ewsText = await ewsRes.text();
          if (!ewsRes.ok) throw new Error(`FindItem failed (${ewsRes.status}): ${ewsText}`);

          const items: Array<{ id: string; subject: string; from: string; received: string }> = [];
          const itemRegex = /<t:Message>([\s\S]*?)<\/t:Message>/g;
          let match;
          while ((match = itemRegex.exec(ewsText)) !== null) {
            const block = match[1];
            const id = (/<t:ItemId Id="([^"]+)"/.exec(block) ?? [])[1] ?? '';
            const subject = (/<t:Subject>(.*?)<\/t:Subject>/.exec(block) ?? [])[1] ?? '';
            const from = (/<t:EmailAddress>(.*?)<\/t:EmailAddress>/.exec(block) ?? [])[1] ?? '';
            const received =
              (/<t:DateTimeReceived>(.*?)<\/t:DateTimeReceived>/.exec(block) ?? [])[1] ?? '';
            items.push({ id, subject, from, received });
          }

          return {
            content: [{ type: 'text' as const, text: JSON.stringify(items, null, 2) }],
          };
        } catch (error) {
          return errorResult((error as Error).message);
        }
      }
    );
  }

  // ── update-todo-cache ──────────────────────────────────────────────────────
  // Writes the server's own disk and reads /me, so stdio (or local) and a signed-in user only.
  // It writes nothing to Microsoft 365, so --read-only keeps it.
  if (wanted('update-todo-cache') && !options.httpMode) {
    server.registerTool(
      'update-todo-cache',
      {
        description: `Fetch all flagged todo tasks + flagged mail messages from Microsoft Graph,
join them on normalized subject, and write a structured JSON cache to disk.

Use this to keep a local cache of flagged/actionable items for use in status overviews.

Returns: { updated, counts: { flaggedEmails, matched, unmatched, total } }

⚠️ NOTE: Graph API uses two incompatible ID formats (OWA AAMk vs REST AAkA),
so the join uses normalized subject matching. Emails in non-standard folders
(junk, archive) may not match — they are included as tasks without mail metadata.`,
        inputSchema: withServedInputSchema(
          z.object({
            account: z
              .string()
              .optional()
              .describe(
                'Microsoft account email to use. Required when multiple accounts are configured.'
              ),
            outputPath: z
              .string()
              .describe(
                'Path of the .json file to write (todo-cache.json), inside the working directory.'
              ),
          }),
          'update-todo-cache'
        ),
        annotations: {
          title: 'update-todo-cache',
          readOnlyHint: false, // writes a local file
          destructiveHint: false,
          openWorldHint: true,
        },
      },
      async ({ account, outputPath }) => {
        try {
          // Checked before any request, so a refused path costs no Graph calls
          const resolvedPath = path.resolve(outputPath);
          const allowedDir = path.resolve(process.cwd());
          const relative = path.relative(allowedDir, resolvedPath);
          if (
            relative.startsWith('..') ||
            path.isAbsolute(relative) ||
            !resolvedPath.toLowerCase().endsWith('.json')
          ) {
            return errorResult('outputPath must be a .json file within the working directory');
          }

          const accessToken = await resolveAccessToken(authManager, account);

          // 1. Get flaggedEmails list ID
          logger.info('update-todo-cache: fetching todo lists');
          const listsResult = (await graphClient.makeRequest('/me/todo/lists', {
            accessToken,
          })) as {
            value?: Array<{ id: string; wellknownListName: string; displayName: string }>;
          };

          const flaggedList = listsResult?.value?.find(
            (l) => l.wellknownListName === 'flaggedEmails'
          );
          if (!flaggedList) {
            throw new Error('Flagged Emails todo list not found');
          }

          // 2. Fetch all flagged todo tasks (paginated)
          logger.info('update-todo-cache: fetching flagged todo tasks');
          const tasks = (await fetchAllPages(
            graphClient,
            `/me/todo/lists/${flaggedList.id}/tasks?$filter=status ne 'completed'&$top=999`,
            accessToken
          )) as Array<{
            id: string;
            title: string;
            status: string;
            importance: string;
            categories: string[];
            createdDateTime: string;
            dueDateTime?: { dateTime: string };
            linkedResources?: Array<{ externalId?: string; webUrl?: string }>;
          }>;
          logger.info(`update-todo-cache: ${tasks.length} flagged tasks fetched`);

          // 3. Fetch flagged mail messages (paginated)
          // ConsistencyLevel: eventual required for flag/flagStatus filter
          logger.info('update-todo-cache: fetching flagged mail messages');
          const mails = (await fetchAllPages(
            graphClient,
            `/me/messages?$filter=flag/flagStatus eq 'flagged'&$select=id,subject,from,receivedDateTime,bodyPreview,categories&$top=999&$count=true`,
            accessToken,
            { ConsistencyLevel: 'eventual' }
          )) as Array<{
            id: string;
            subject: string;
            from: { emailAddress: { address: string; name: string } };
            receivedDateTime: string;
            bodyPreview: string;
            categories: string[];
          }>;
          logger.info(`update-todo-cache: ${mails.length} flagged mails fetched`);

          // 4. Join on normalized subject (most recent mail wins on collision)
          const mailBySubject = new Map<string, (typeof mails)[0]>();
          for (const mail of mails) {
            mailBySubject.set(normalizeSubject(mail.subject), mail);
          }

          const items = tasks.map((task) => {
            const mail = mailBySubject.get(normalizeSubject(task.title));
            const lr = task.linkedResources?.[0];
            return {
              taskId: task.id,
              title: task.title,
              categories: task.categories ?? [],
              date: mail?.receivedDateTime ?? task.createdDateTime,
              from: mail?.from?.emailAddress?.address ?? null,
              fromName: mail?.from?.emailAddress?.name ?? null,
              summary: mail?.bodyPreview?.replace(/\s+/g, ' ').trim() ?? null,
              extId: lr?.externalId ?? null,
              dueDate: task.dueDateTime?.dateTime ?? null,
              importance: task.importance,
            };
          });

          const matched = items.filter((i) => i.from !== null).length;

          // 5. Write cache
          const cache = {
            updated: new Date().toISOString(),
            counts: {
              flaggedEmails: items.length,
              matched,
              unmatched: items.length - matched,
              total: items.length,
            },
            flaggedEmails: items,
          };

          writeFileSync(resolvedPath, JSON.stringify(cache, null, 2), 'utf8');
          logger.info('update-todo-cache: cache written');

          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify(
                  { success: true, updated: cache.updated, counts: cache.counts },
                  null,
                  2
                ),
              },
            ],
          };
        } catch (error) {
          logger.error(`update-todo-cache failed: ${(error as Error).message}`);
          return errorResult((error as Error).message);
        }
      }
    );
  }

  // ── beta-get (debug tool) ─────────────────────────────────────────────────
  // A pass-through for any path, so it would walk around a --user-fields boundary.
  if (wanted('beta-get') && !options.userFields) {
    server.registerTool(
      'beta-get',
      {
        description: `Debug tool: GET any Graph endpoint using the /beta API version instead of v1.0.
Returns the raw JSON response — useful for discovering undocumented properties.`,
        inputSchema: withServedInputSchema(
          z.object({
            endpoint: z
              .string()
              .describe(
                'Graph endpoint path starting with "/", e.g. /me/todo/lists/{id}/tasks/{id}. A query string is allowed.'
              ),
            account: z.string().optional().describe('Account email'),
          }),
          'beta-get'
        ),
        annotations: { title: 'beta-get', readOnlyHint: true, openWorldHint: true },
      },
      async ({ endpoint, account }) => {
        if (!endpoint.startsWith('/') || !isUnalteredGraphPath(endpoint.split('?')[0])) {
          return errorResult(
            'endpoint must be a relative Graph path starting with "/", without "." or ".." segments, a fragment or a backslash.'
          );
        }
        try {
          // Without an account the graph client uses the selected account, as before
          const accessToken = account ? await resolveAccessToken(authManager, account) : undefined;
          const result = await graphClient.makeRequest(endpoint, {
            accessToken,
            apiVersion: 'beta',
          });
          return {
            content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
          };
        } catch (error) {
          return errorResult((error as Error).message);
        }
      }
    );
  }
}
