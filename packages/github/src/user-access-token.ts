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
};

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
  if (
    !mapping.tokenExpiresAt ||
    mapping.tokenExpiresAt.getTime() - Date.now() > REFRESH_MARGIN_MS
  ) {
    return mapping.accessToken;
  }
  if (!mapping.refreshToken) {
    return null;
  }

  const [clientId, clientSecret] = await Promise.all([
    resolveDeploymentEnvVar('R_GITHUB_CLIENT_ID'),
    resolveDeploymentEnvVar('R_GITHUB_CLIENT_SECRET'),
  ]);
  if (!clientId || !clientSecret) {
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
        refresh_token: mapping.refreshToken,
      }).toString(),
    },
  );
  if (!response.ok) {
    return null;
  }
  const refreshed = (await response.json()) as GitHubRefreshResponse;
  if (!refreshed.access_token) {
    return null;
  }

  await db
    .update(githubUserMappings)
    .set({
      accessToken: refreshed.access_token,
      refreshToken: refreshed.refresh_token ?? mapping.refreshToken,
      tokenExpiresAt:
        typeof refreshed.expires_in === 'number'
          ? new Date(Date.now() + refreshed.expires_in * 1000)
          : null,
      updatedAt: new Date(),
    })
    .where(eq(githubUserMappings.id, mapping.id));

  return refreshed.access_token;
}
