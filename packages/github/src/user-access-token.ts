import { decryptText } from '@roomote/db/encryption';
import {
  db,
  desc,
  eq,
  githubUserMappings,
  resolveDeploymentEnvVar,
} from '@roomote/db/server';

/** Refresh a little early so a token never expires mid-request. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

type GitHubRefreshResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  /** GitHub reports a refused refresh with status 200 and this code. */
  error?: string;
};

/** Never logs a token: only the status and GitHub's error code. */
function logRefreshFailure(status: number, error: string | undefined): void {
  console.warn(
    JSON.stringify({
      event: 'github_user_token_refresh_failed',
      status,
      error: error ?? null,
    }),
  );
}

/**
 * The GitHub user-to-server token a person saved when they linked GitHub,
 * refreshed when it is about to expire, or null when there is none to use.
 *
 * It acts as that person through the GitHub App, so GitHub shows them as the
 * author of what it creates, and it can do only what both they and the App
 * may do. Kojo uses it only to open a pull request; pushes stay on the App's
 * installation token.
 */
export async function getGitHubUserAccessToken(
  userId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const mapping = await db.query.githubUserMappings.findFirst({
    where: eq(githubUserMappings.userId, userId),
    orderBy: [desc(githubUserMappings.updatedAt)],
    columns: {
      id: true,
      accessToken: true,
      refreshToken: true,
      tokenExpiresAt: true,
    },
  });
  if (!mapping?.accessToken) {
    return null;
  }
  // Encrypted columns come back as ciphertext; decrypt before use.
  if (
    !mapping.tokenExpiresAt ||
    mapping.tokenExpiresAt.getTime() - Date.now() > REFRESH_MARGIN_MS
  ) {
    return decryptText(mapping.accessToken);
  }
  if (!mapping.refreshToken) {
    logRefreshFailure(0, 'no_refresh_token');
    return null;
  }
  const refreshToken = decryptText(mapping.refreshToken);

  const [clientId, clientSecret] = await Promise.all([
    resolveDeploymentEnvVar('R_GITHUB_CLIENT_ID'),
    resolveDeploymentEnvVar('R_GITHUB_CLIENT_SECRET'),
  ]);
  if (!clientId || !clientSecret) {
    logRefreshFailure(0, 'missing_client_credentials');
    return null;
  }

  const response = await fetchImpl(
    'https://github.com/login/oauth/access_token',
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }).toString(),
    },
  );
  const refreshed = (await response
    .json()
    .catch(() => ({}))) as GitHubRefreshResponse;
  if (!response.ok || !refreshed.access_token) {
    logRefreshFailure(response.status, refreshed.error);
    return null;
  }

  await db
    .update(githubUserMappings)
    .set({
      accessToken: refreshed.access_token,
      refreshToken: refreshed.refresh_token ?? refreshToken,
      tokenExpiresAt:
        typeof refreshed.expires_in === 'number'
          ? new Date(Date.now() + refreshed.expires_in * 1000)
          : null,
      updatedAt: new Date(),
    })
    .where(eq(githubUserMappings.id, mapping.id));

  return refreshed.access_token;
}
