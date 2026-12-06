// Fork (Tailormade): every Graph request asks for immutable Outlook IDs.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import GraphClient, { withImmutableIdPreference } from '../src/graph-client.js';
import type { AuthManager } from '../src/auth.js';
import type { AppSecrets } from '../src/secrets.js';

vi.mock('../src/logger.js', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

describe('withImmutableIdPreference', () => {
  it('asks for immutable IDs when the caller sends no Prefer', () => {
    expect(withImmutableIdPreference('')).toBe('IdType="ImmutableId"');
  });

  it('keeps the caller values after the IdType', () => {
    expect(withImmutableIdPreference('outlook.timezone="Europe/Brussels"')).toBe(
      'IdType="ImmutableId", outlook.timezone="Europe/Brussels"'
    );
  });

  it('leaves an IdType the caller picked alone', () => {
    expect(withImmutableIdPreference('IdType="RestId"')).toBe('IdType="RestId"');
  });
});

describe('Graph requests send Prefer: IdType="ImmutableId"', () => {
  let client: GraphClient;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({ value: [] }),
      text: async () => '{"value":[]}',
      arrayBuffer: async () => new TextEncoder().encode('{"value":[]}').buffer,
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    client = new GraphClient(
      { getToken: vi.fn().mockResolvedValue('token') } as unknown as AuthManager,
      { cloudType: 'global' } as unknown as AppSecrets
    );
  });

  function sentPrefer(): string | undefined {
    const init = fetchMock.mock.calls[0][1] as { headers: Record<string, string> };
    return init.headers.Prefer;
  }

  it('on a plain request', async () => {
    await client.graphRequest('/me/messages', { method: 'GET' });
    expect(sentPrefer()).toBe('IdType="ImmutableId"');
  });

  it('merged with a caller Prefer, whatever its casing', async () => {
    await client.graphRequest('/me/events', {
      method: 'GET',
      headers: { prefer: 'outlook.timezone="UTC"' },
    });
    const init = fetchMock.mock.calls[0][1] as { headers: Record<string, string> };
    expect(init.headers.prefer).toBeUndefined();
    expect(sentPrefer()).toBe('IdType="ImmutableId", outlook.timezone="UTC"');
  });
});
