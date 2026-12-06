// Fork (Tailormade): custom tools, ported from the fork's test/custom-tools.test.ts to SDK v2.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Mock fs before any imports that use it
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, writeFileSync: vi.fn() };
});
vi.mock('../src/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { writeFileSync } from 'fs';
import type { McpServer } from '@modelcontextprotocol/server';
import {
  normalizeSubject,
  registerCustomTools,
  type CustomToolsOptions,
} from '../src/custom-tools.js';

type Result = { isError?: boolean; content: Array<{ type: string; text: string }> };
type Handler = (params: Record<string, unknown>) => Promise<Result>;

/** Capture tool handlers registered via server.registerTool() */
function createMockServer() {
  const handlers = new Map<string, { handler: Handler; config: Record<string, unknown> }>();
  const server = {
    registerTool: vi.fn((name: string, config: Record<string, unknown>, handler: Handler) => {
      handlers.set(name, { handler, config });
    }),
  } as unknown as McpServer;
  return { server, handlers };
}

function createMockGraphClient(makeRequestFn: ReturnType<typeof vi.fn> = vi.fn()) {
  return { makeRequest: makeRequestFn } as never;
}

function createMockAuthManager(opts?: { oauthEnabled?: boolean; token?: string }) {
  return {
    isOAuthModeEnabled: vi.fn().mockReturnValue(opts?.oauthEnabled ?? false),
    getTokenForAccount: vi.fn().mockResolvedValue(opts?.token ?? 'tok'),
  } as never;
}

function register(options: CustomToolsOptions = {}, makeRequest = vi.fn()) {
  const { server, handlers } = createMockServer();
  registerCustomTools(server, createMockGraphClient(makeRequest), {
    authManager: createMockAuthManager(),
    ...options,
  });
  return handlers;
}

// ─── normalizeSubject ─────────────────────────────────────────────────────

describe('normalizeSubject', () => {
  it.each([
    ['', ''],
    [undefined, ''],
    ['Re: Invoice', 'invoice'],
    ['FW: Invoice', 'invoice'],
    ['Fwd: Invoice', 'invoice'],
    ['TR: Invoice', 'invoice'],
    ['AW: Invoice', 'invoice'],
    ['invoice', 'invoice'],
    ['  Multiple   Spaces  ', 'multiple spaces'],
    ['re: Invoice', 'invoice'],
    ['Re: Re: Invoice', 'invoice'],
    ['FW: Re: Invoice', 'invoice'],
    ['Re: FW: Re: Invoice', 'invoice'],
  ])('normalizeSubject(%j) → %j', (input, expected) => {
    expect(normalizeSubject(input as string | undefined)).toBe(expected);
  });
});

// ─── which tools register ─────────────────────────────────────────────────

describe('registration', () => {
  it('registers all three by default', () => {
    expect([...register().keys()].sort()).toEqual([
      'beta-get',
      'get-archive-messages',
      'update-todo-cache',
    ]);
  });

  it('keeps all three under --read-only (none writes to Microsoft 365)', () => {
    expect(register({ readOnly: true }).size).toBe(3);
  });

  it('leaves update-todo-cache out in HTTP mode', () => {
    expect(register({ httpMode: true }).has('update-todo-cache')).toBe(false);
  });

  it('registers none in app mode (no application permissions)', () => {
    expect(register({ appMode: true }).size).toBe(0);
  });

  it('leaves beta-get out under --user-fields', () => {
    expect(register({ userFields: 'id,displayName' }).has('beta-get')).toBe(false);
  });

  it('honours --enabled-tools', () => {
    expect([...register({ enabledTools: '^beta-get$' }).keys()]).toEqual(['beta-get']);
  });

  it('marks get-archive-messages and beta-get read-only, update-todo-cache not', () => {
    const handlers = register();
    const hint = (name: string) =>
      (handlers.get(name)!.config.annotations as { readOnlyHint: boolean }).readOnlyHint;
    expect(hint('get-archive-messages')).toBe(true);
    expect(hint('beta-get')).toBe(true);
    expect(hint('update-todo-cache')).toBe(false);
  });
});

// ─── get-archive-messages ─────────────────────────────────────────────────

describe('get-archive-messages', () => {
  const originalFetch = global.fetch;
  let handler: Handler;

  beforeEach(() => {
    global.fetch = vi.fn();
    vi.stubEnv('EWS_CLIENT_ID', '');
    vi.stubEnv('EWS_CLIENT_SECRET', '');
    vi.stubEnv('EWS_TENANT_ID', '');
    handler = register().get('get-archive-messages')!.handler;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.unstubAllEnvs();
  });

  function withCredentials() {
    vi.stubEnv('EWS_CLIENT_ID', 'id');
    vi.stubEnv('EWS_CLIENT_SECRET', 'secret');
    vi.stubEnv('EWS_TENANT_ID', 'tenant');
  }

  it('missing env vars → isError', async () => {
    const result = await handler({ account: 'user@test.com' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('EWS_CLIENT_ID');
  });

  it('EWS token fetch fails → isError', async () => {
    withCredentials();
    vi.mocked(global.fetch).mockResolvedValue({
      ok: false,
      text: async () => 'Unauthorized',
    } as Response);
    const result = await handler({ account: 'user@test.com' });
    expect(result.isError).toBe(true);
  });

  it('FindFolder returns no folders → isError', async () => {
    withCredentials();
    let callCount = 0;
    vi.mocked(global.fetch).mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        return { ok: true, json: async () => ({ access_token: 'tok123' }) } as Response;
      }
      return {
        ok: true,
        text: async () => '<soap:Body><m:FindFolderResponse></m:FindFolderResponse></soap:Body>',
      } as Response;
    });

    const result = await handler({ account: 'user@test.com' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('archive folders');
  });

  it('successful flow returns items array and escapes the search in the SOAP body', async () => {
    withCredentials();
    const bodies: string[] = [];
    let callCount = 0;
    vi.mocked(global.fetch).mockImplementation(async (_url, init) => {
      callCount++;
      bodies.push(String(init?.body ?? ''));
      if (callCount === 1) {
        return { ok: true, json: async () => ({ access_token: 'tok123' }) } as Response;
      }
      if (callCount === 2) {
        return { ok: true, text: async () => '<t:FolderId Id="AAA123"/>' } as Response;
      }
      return {
        ok: true,
        text: async () =>
          `<t:Message>
            <t:ItemId Id="MSG1"/>
            <t:Subject>Test Subject</t:Subject>
            <t:EmailAddress>sender@test.com</t:EmailAddress>
            <t:DateTimeReceived>2026-01-15T10:00:00Z</t:DateTimeReceived>
          </t:Message>`,
      } as Response;
    });

    const result = await handler({ account: 'user@test.com', search: 'a"<b>&c' });
    expect(result.isError).toBeUndefined();
    const items = JSON.parse(result.content[0].text);
    expect(items).toEqual([
      {
        id: 'MSG1',
        subject: 'Test Subject',
        from: 'sender@test.com',
        received: '2026-01-15T10:00:00Z',
      },
    ]);
    expect(bodies[2]).toContain('Value="a&quot;&lt;b&gt;&amp;c"');
    expect(bodies[2]).toContain('<t:FolderId Id="AAA123"/>');
  });
});

// ─── update-todo-cache ────────────────────────────────────────────────────

describe('update-todo-cache', () => {
  let handler: Handler;
  let makeRequestMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.mocked(writeFileSync).mockReset();
    makeRequestMock = vi.fn();
    handler = register({}, makeRequestMock).get('update-todo-cache')!.handler;
  });

  it('flaggedEmails list not found → isError', async () => {
    makeRequestMock.mockResolvedValue({ value: [] });
    const result = await handler({ outputPath: './todo-cache.json' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Flagged Emails todo list not found');
  });

  it.each(['../outside.json', './todo-cache.txt'])(
    'refuses outputPath %s before any request',
    async (outputPath) => {
      const result = await handler({ outputPath });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('within the working directory');
      expect(makeRequestMock).not.toHaveBeenCalled();
      expect(writeFileSync).not.toHaveBeenCalled();
    }
  );

  it('successful cache write, following nextLink pages', async () => {
    makeRequestMock.mockImplementation(async (endpoint: string) => {
      if (endpoint === '/me/todo/lists') {
        return {
          value: [{ id: 'list1', wellknownListName: 'flaggedEmails', displayName: 'Flagged' }],
        };
      }
      if (endpoint.startsWith('/me/todo/lists/list1/tasks?')) {
        return {
          value: [
            {
              id: 't1',
              title: 'Invoice ABC',
              status: 'notStarted',
              importance: 'normal',
              categories: [],
              createdDateTime: '2026-01-01T10:00:00Z',
            },
          ],
          '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/todo/lists/list1/tasks/page2',
        };
      }
      if (endpoint === '/me/todo/lists/list1/tasks/page2') {
        return {
          value: [
            {
              id: 't2',
              title: 'Other',
              status: 'notStarted',
              importance: 'high',
              categories: [],
              createdDateTime: '2026-01-02T10:00:00Z',
            },
          ],
        };
      }
      if (endpoint.startsWith('/me/messages')) {
        return {
          value: [
            {
              id: 'm1',
              subject: 'RE: Invoice ABC',
              from: { emailAddress: { address: 'test@example.com', name: 'Test' } },
              receivedDateTime: '2026-01-01T09:00:00Z',
              bodyPreview: 'Preview   text',
              categories: [],
            },
          ],
        };
      }
      return { value: [] };
    });

    const result = await handler({ outputPath: './todo-cache.json' });
    expect(result.isError).toBeUndefined();
    expect(writeFileSync).toHaveBeenCalledOnce();

    const written = JSON.parse(vi.mocked(writeFileSync).mock.calls[0][1] as string);
    expect(written.counts).toEqual({ flaggedEmails: 2, matched: 1, unmatched: 1, total: 2 });
    expect(written.flaggedEmails[0]).toMatchObject({
      taskId: 't1',
      from: 'test@example.com',
      summary: 'Preview text',
    });

    const mailCall = makeRequestMock.mock.calls.find(([e]) => e.startsWith('/me/messages'));
    expect(mailCall![1].headers).toEqual({ ConsistencyLevel: 'eventual' });
    expect(mailCall![1].accessToken).toBe('tok');
  });
});

// ─── beta-get ────────────────────────────────────────────────────────────

describe('beta-get', () => {
  let handler: Handler;
  let makeRequestMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    makeRequestMock = vi.fn();
    handler = register({}, makeRequestMock).get('beta-get')!.handler;
  });

  it('successful GET on /beta returns the JSON', async () => {
    makeRequestMock.mockResolvedValue({ displayName: 'Test User' });
    const result = await handler({ endpoint: '/me/profile?$select=displayName' });
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toEqual({ displayName: 'Test User' });
    expect(makeRequestMock).toHaveBeenCalledWith('/me/profile?$select=displayName', {
      accessToken: undefined,
      apiVersion: 'beta',
    });
  });

  it('uses the named account token', async () => {
    makeRequestMock.mockResolvedValue({});
    await handler({ endpoint: '/me', account: 'a@b.c' });
    expect(makeRequestMock.mock.calls[0][1].accessToken).toBe('tok');
  });

  it('makeRequest throws → isError', async () => {
    makeRequestMock.mockRejectedValue(new Error('Graph error'));
    const result = await handler({ endpoint: '/me/profile' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Graph error');
  });

  it.each(['me/profile', '/me/../users', 'https://evil.example/x'])(
    'refuses %s',
    async (endpoint) => {
      const result = await handler({ endpoint });
      expect(result.isError).toBe(true);
      expect(makeRequestMock).not.toHaveBeenCalled();
    }
  );
});
