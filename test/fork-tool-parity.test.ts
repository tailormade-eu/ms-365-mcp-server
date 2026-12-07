// Fork (Tailormade): "niets verliezen". docs/fork-tools-baseline-2026-12-06.json lists every
// tool name the fork registered before it was rebased on upstream (main @ ca8d260). This
// test registers the whole surface the way the server does in org mode and fails when one
// of those names is no longer offered.
import { McpServer } from '@modelcontextprotocol/server';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, expect, it, vi } from 'vitest';
import type AuthManager from '../src/auth.js';
import { registerAuthTools } from '../src/auth-tools.js';
import { registerCustomTools } from '../src/custom-tools.js';
import type GraphClient from '../src/graph-client.js';
import { registerDiscoveryTools, registerGraphTools } from '../src/graph-tools.js';

vi.mock('../src/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const baseline = JSON.parse(
  readFileSync(path.join(__dirname, '..', 'docs', 'fork-tools-baseline-2026-12-06.json'), 'utf8')
) as {
  tools: Array<{
    name: string;
    method?: string;
    path?: string;
    handler?: string;
    personalMode: boolean;
  }>;
  discoveryModeTools: string[];
};

// Tools dropped on purpose, each with its decision. Every other baseline name must stay.
// Raoul 2026-12-07 («3»): Graph v1.0 answers 404 on GET and POST
// /chats/{id}/messages/{id}/replies; replies exist on channel messages only (upstream a976fb3).
// Raoul 2026-12-07 («1»): the 34 old fork names (aliases), each a copy of an upstream tool; 0 skill uses, 4 calls in 90 days.
const droppedByDecision = new Set([
  'list-chat-message-replies',
  'reply-to-chat-message',
  'add-channel-tab',
  'add-event-attachment',
  'add-excel-table-row',
  'clear-me-presence',
  'clear-preferred-presence',
  'create-drive-item-link',
  'create-folder',
  'create-sharepoint-site-list-item',
  'delete-sharepoint-site-list-item',
  'dismiss-reminder',
  'get-mail-mime-content',
  'get-site-onenote-page-content',
  'list-associated-teams',
  'list-attendance-report-participants',
  'list-member-of',
  'list-people',
  'list-personal-apps',
  'list-planner-buckets',
  'list-site-content-types',
  'list-site-onenote-notebooks',
  'list-site-onenote-section-pages',
  'list-site-onenote-sections',
  'list-trending-files',
  'move-drive-item',
  'preview-drive-item',
  'remove-drive-item-permission',
  'renew-subscription',
  'send-me-activity-notification',
  'set-preferred-presence',
  'set-status-message',
  'snooze-reminder',
  'update-onenote-page',
  'update-profile-photo',
  'update-sharepoint-site-list-item',
]);

function newServer(): McpServer {
  return new McpServer({ name: 'test', version: '1.0.0' }, { capabilities: { tools: {} } });
}

function registeredNames(register: (server: McpServer) => void): Set<string> {
  const server = newServer();
  const spy = vi.spyOn(server, 'registerTool');
  register(server);
  return new Set(spy.mock.calls.map(([name]) => name as string));
}

const authManager = {
  isOAuthModeEnabled: () => false,
} as unknown as AuthManager;
const graphClient = {} as unknown as GraphClient;

describe('fork tool parity with the pre-rebase fork', () => {
  it('reads a baseline of 443 tools', () => {
    expect(baseline.tools).toHaveLength(443);
  });

  it('still registers every baseline tool name', () => {
    const names = registeredNames((server) => {
      registerAuthTools(server, authManager);
      registerGraphTools(server, graphClient, {
        orgMode: true,
        authManager,
        multiAccount: true,
        accountNames: [],
      });
      registerCustomTools(server, graphClient, { authManager });
    });

    const missing = baseline.tools
      .map((t) => t.name)
      .filter((name) => !droppedByDecision.has(name))
      .filter((name) => !names.has(name));
    expect(missing, `${missing.length} fork tool(s) no longer registered`).toEqual([]);

    const stillThere = [...droppedByDecision].filter((name) => names.has(name));
    expect(stillThere, 'tools dropped by decision are registered again').toEqual([]);
  });

  it('still registers, without --org-mode, every tool the fork registered there', () => {
    const names = registeredNames((server) => {
      registerAuthTools(server, authManager);
      registerGraphTools(server, graphClient, { authManager });
      registerCustomTools(server, graphClient, { authManager });
    });

    const missing = baseline.tools
      .filter((t) => t.personalMode)
      .map((t) => t.name)
      .filter((name) => !droppedByDecision.has(name))
      .filter((name) => !names.has(name));
    expect(
      missing,
      `${missing.length} fork tool(s) no longer registered without --org-mode`
    ).toEqual([]);
  });

  it('still offers the discovery-mode tools the fork had', () => {
    const names = registeredNames((server) =>
      registerDiscoveryTools(server, graphClient, { orgMode: true, authManager })
    );
    const missing = baseline.discoveryModeTools
      .filter((name) => !droppedByDecision.has(name))
      .filter((name) => !names.has(name));
    expect(missing).toEqual([]);
  });
});
