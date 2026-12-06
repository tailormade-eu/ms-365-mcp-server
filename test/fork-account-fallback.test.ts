// Fork (Tailormade, a893fe3): a selected account that is gone from the cache must not
// silently become the first cached account when there is more than one.
import type { AccountInfo, Configuration } from '@azure/msal-node';
import { describe, expect, it, vi } from 'vitest';
import AuthManager from '../src/auth.js';

vi.mock('../src/logger.js', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

const msalConfig: Configuration = {
  auth: { clientId: 'test-client', authority: 'https://login.microsoftonline.com/common' },
};

const a = { username: 'a@example.com', name: 'A', homeAccountId: 'a.home' } as AccountInfo;
const b = { username: 'b@example.com', name: 'B', homeAccountId: 'b.home' } as AccountInfo;

function createAuth(accounts: AccountInfo[], selectedAccountId: string | null) {
  const auth = new AuthManager(msalConfig, ['User.Read']);
  Object.assign(auth as unknown as Record<string, unknown>, {
    msalApp: {
      getTokenCache: () => ({ getAllAccounts: vi.fn().mockResolvedValue(accounts) }),
    },
    selectedAccountId,
  });
  return auth;
}

describe('getCurrentAccount with a selected account that is not cached', () => {
  it('refuses to pick one of several accounts', async () => {
    await expect(createAuth([a, b], 'gone.home').getCurrentAccount()).rejects.toThrow(
      /refusing to silently pick one.*a@example\.com, b@example\.com/
    );
  });

  it('uses the only cached account', async () => {
    expect((await createAuth([a], 'gone.home').getCurrentAccount())?.homeAccountId).toBe('a.home');
  });

  it('still returns the selected account when it is cached', async () => {
    expect((await createAuth([a, b], 'b.home').getCurrentAccount())?.homeAccountId).toBe('b.home');
  });
});
