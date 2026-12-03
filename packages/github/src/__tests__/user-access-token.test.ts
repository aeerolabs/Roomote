import { beforeEach, describe, expect, it, vi } from 'vitest';

const { findFirst, set, where, resolveEnv } = vi.hoisted(() => ({
  findFirst: vi.fn(),
  set: vi.fn(),
  where: vi.fn(),
  resolveEnv: vi.fn(),
}));
vi.mock('@roomote/db/server', async (original) => ({
  ...(await original<typeof import('@roomote/db/server')>()),
  db: {
    query: { githubUserMappings: { findFirst } },
    update: () => ({ set: (values: unknown) => (set(values), { where }) }),
  },
  resolveDeploymentEnvVar: resolveEnv,
}));
// Stored values are ciphertext; the helper must decrypt them.
vi.mock('@roomote/db/encryption', () => ({
  decryptText: (value: string) => value.replace(/^enc:/, ''),
}));
import { getGitHubUserAccessToken } from '../user-access-token';

const inAnHour = () => new Date(Date.now() + 60 * 60 * 1000);
const aMinuteAgo = () => new Date(Date.now() - 60 * 1000);

beforeEach(() => {
  findFirst.mockReset();
  set.mockReset();
  where.mockReset().mockResolvedValue(undefined);
  resolveEnv
    .mockReset()
    .mockImplementation(async (name: string) =>
      name === 'R_GITHUB_CLIENT_ID' ? 'client-id' : 'client-secret',
    );
});

describe('getGitHubUserAccessToken', () => {
  it('returns the saved token while it is still fresh', async () => {
    findFirst.mockResolvedValue({
      id: 'm1',
      accessToken: 'enc:user-token',
      refreshToken: 'refresh',
      tokenExpiresAt: inAnHour(),
    });
    const fetchImpl = vi.fn();
    expect(await getGitHubUserAccessToken('david', fetchImpl)).toBe(
      'user-token',
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refreshes an expired token, saves the new one, and keeps secrets out of the URL', async () => {
    findFirst.mockResolvedValue({
      id: 'm1',
      accessToken: 'enc:old-token',
      refreshToken: 'enc:old-refresh',
      tokenExpiresAt: aMinuteAgo(),
    });
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: 'new-token',
          refresh_token: 'new-refresh',
          expires_in: 28800,
        }),
      ),
    );
    expect(await getGitHubUserAccessToken('david', fetchImpl)).toBe(
      'new-token',
    );
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://github.com/login/oauth/access_token');
    expect(String(init.body)).toContain('grant_type=refresh_token');
    expect(String(init.body)).toContain('refresh_token=old-refresh');
    expect(url).not.toContain('old-refresh');
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        accessToken: 'new-token',
        refreshToken: 'new-refresh',
      }),
    );
  });

  it('gives up when there is no token or the refresh fails', async () => {
    findFirst.mockResolvedValueOnce(undefined);
    expect(await getGitHubUserAccessToken('nobody', vi.fn())).toBeNull();

    findFirst.mockResolvedValueOnce({
      id: 'm1',
      accessToken: 'old-token',
      refreshToken: 'old-refresh',
      tokenExpiresAt: aMinuteAgo(),
    });
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response('bad', { status: 401 }));
    expect(await getGitHubUserAccessToken('david', fetchImpl)).toBeNull();
    expect(set).not.toHaveBeenCalled();
  });
});
