// Fork (Tailormade): old fork tool names and the two download tools upstream dropped.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type GraphClient from '../src/graph-client.js';
import {
  buildDiscoverySearchIndex,
  buildToolsRegistry,
  registerGraphTools,
  scoreDiscoveryQuery,
} from '../src/graph-tools.js';
import { loadForkAliases, withForkAliases } from '../src/lib/fork-aliases.js';

vi.mock('../src/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type ToolHandler = (params: Record<string, unknown>) => Promise<unknown>;

const aliases = loadForkAliases();

// A value for every path param of a generated path such as /me/events/:eventId
function placeholders(path: string): Record<string, string> {
  return Object.fromEntries([...path.matchAll(/:([a-zA-Z][a-zA-Z0-9]*)/g)].map((m) => [m[1], 'x']));
}

describe('withForkAliases', () => {
  const entries = [{ toolName: 'new-name', llmTip: 'Tip.' }, { toolName: 'other' }];

  it('copies the target under the old name and says whose copy it is', () => {
    const out = withForkAliases(entries, { 'old-name': 'new-name' });
    expect(out.at(-1)).toEqual({
      toolName: 'old-name',
      forkAliasOf: 'new-name',
      llmTip: 'Tip. Same tool as new-name; this name is kept for existing prompts.',
    });
    expect(out).toHaveLength(3);
  });

  it('reports and leaves out an alias whose target is missing', () => {
    const report = vi.fn();
    expect(withForkAliases(entries, { 'old-name': 'gone' }, report)).toEqual(entries);
    expect(report).toHaveBeenCalledWith(expect.stringMatching(/does not exist/));
  });

  it('reports and leaves out an alias that already is a tool', () => {
    const report = vi.fn();
    expect(withForkAliases(entries, { other: 'new-name' }, report)).toEqual(entries);
    expect(report).toHaveBeenCalledWith(expect.stringMatching(/already a tool/));
  });
});

describe('fork aliases in discovery mode', () => {
  it('can be executed by name but are not listed twice by search', () => {
    const registry = buildToolsRegistry(false, true);
    const index = buildDiscoverySearchIndex(registry);
    for (const alias of Object.keys(aliases)) {
      expect(registry.has(alias), alias).toBe(true);
      expect(index.nameTokens.has(alias), alias).toBe(false);
    }
    const hits = scoreDiscoveryQuery('snooze reminder', index).map((r) => r.id);
    expect(hits).toContain('snooze-calendar-event-reminder');
    expect(hits).not.toContain('snooze-reminder');
  });
});

describe('fork aliases on the real tool surface', () => {
  let server: { registerTool: ReturnType<typeof vi.fn>; server: object };
  let graphClient: GraphClient;

  beforeEach(() => {
    vi.stubEnv('MS365_MCP_REQUIRE_CONFIRM', 'false');
    server = { registerTool: vi.fn(), server: {} };
    graphClient = {
      graphRequest: vi.fn().mockResolvedValue({
        content: [{ type: 'text', text: JSON.stringify({ id: 'x' }) }],
      }),
      serialize: vi.fn((value) => JSON.stringify(value)),
    } as unknown as GraphClient;
    registerGraphTools(server, graphClient, { orgMode: true });
  });

  afterEach(() => vi.unstubAllEnvs());

  function handler(name: string): ToolHandler {
    const call = server.registerTool.mock.calls.find((c: unknown[]) => c[0] === name);
    expect(call, `tool ${name} should be registered`).toBeDefined();
    return call![call!.length - 1] as ToolHandler;
  }

  async function sent(name: string, params: Record<string, unknown>) {
    vi.mocked(graphClient.graphRequest).mockClear();
    await handler(name)(params);
    const [url, options] = vi.mocked(graphClient.graphRequest).mock.calls[0];
    return { url, method: options?.method ?? 'GET' };
  }

  it('maps 34 old names', () => {
    expect(Object.keys(aliases)).toHaveLength(34);
  });

  it.each(Object.entries(aliases))('%s sends the same request as %s', async (alias, target) => {
    const registry = buildToolsRegistry(false, true);
    const aliasTool = registry.get(alias)?.tool;
    const targetTool = registry.get(target)?.tool;
    expect(aliasTool?.path).toBe(targetTool?.path);
    expect(aliasTool?.method).toBe(targetTool?.method);
    const params = { ...placeholders(targetTool!.path), body: {} };
    expect(await sent(alias, params)).toEqual(await sent(target, params));
  });

  it('get-mail-attachment returns the attachment JSON (with contentBytes) from the attachment URL', async () => {
    const { url, method } = await sent('get-mail-attachment', {
      messageId: 'm1',
      attachmentId: 'a1',
    });
    expect(method).toBe('GET');
    expect(url).toBe('/me/messages/m1/attachments/a1');
  });

  it('download-onedrive-file-content asks for the drive item, which carries the download URL', async () => {
    const { url, method } = await sent('download-onedrive-file-content', {
      driveId: 'd1',
      driveItemId: 'i1',
    });
    expect(method).toBe('GET');
    expect(url).toBe('/drives/d1/items/i1');
  });

  it('list-excel-worksheet-tables lists the tables of one worksheet', async () => {
    const { url } = await sent('list-excel-worksheet-tables', {
      driveId: 'd1',
      driveItemId: 'i1',
      workbookWorksheetId: 'Sheet1',
    });
    expect(url).toBe('/drives/d1/items/i1/workbook/worksheets/Sheet1/tables');
  });
});
