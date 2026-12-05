import { createHash } from 'node:crypto';

import { resolveThreadReplyLivePreviewUrl } from '@roomote/communication';
import {
  and,
  db,
  desc,
  eq,
  isNull,
  slackCodeChannels,
  slackInstallations,
  taskPullRequests,
  taskRuns,
  tasks,
} from '@roomote/db/server';
import { ALL_REPOSITORIES, NO_REPOSITORIES } from '@roomote/types';

import {
  SlackNotifier,
  type SlackCodeChannelContextBarItem,
  type SlackCodeChannelPrStatus,
} from './slack-notifier';

/** Slack rejects diff views over 1,000,000 bytes (content_too_large). */
export const SLACK_CODE_CHANNEL_DIFF_MAX_BYTES = 990_000;

type CodeChannelTurnStatus = 'in_progress' | 'complete' | 'error';

const SESSION_STATUS_BY_TURN: Record<
  CodeChannelTurnStatus,
  'processing' | 'active'
> = {
  in_progress: 'processing',
  complete: 'active',
  error: 'active',
};

/** Slack holds up to 10 PR tabs per channel. */
export const SLACK_CODE_CHANNEL_MAX_PR_TABS = 10;

export type CodeChannelPullRequestTab = { viewKey: string; prUrl: string };

/** A PR tab for a github.com pull request; Slack reads PR tabs from GitHub only. */
export function githubPullRequestTab(
  prUrl: string,
): CodeChannelPullRequestTab | null {
  const match = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/.exec(
    prUrl,
  );
  if (!match) return null;
  const [, owner, repo, number] = match;
  return {
    viewKey: `${owner}/${repo}#${number}`,
    prUrl: `https://github.com/${owner}/${repo}/pull/${number}`,
  };
}

/** Tabs for a task's pull requests, oldest first, one per PR, at most 10. */
export function pullRequestTabsFor(
  pullRequestsNewestFirst: Array<{ prUrl: string }>,
): CodeChannelPullRequestTab[] {
  const tabs = new Map<string, CodeChannelPullRequestTab>();
  for (const pullRequest of pullRequestsNewestFirst) {
    if (tabs.size >= SLACK_CODE_CHANNEL_MAX_PR_TABS) break;
    const tab = githubPullRequestTab(pullRequest.prUrl);
    if (tab && !tabs.has(tab.viewKey)) tabs.set(tab.viewKey, tab);
  }
  return [...tabs.values()].reverse();
}

const SLACK_PR_STATUSES = new Set<string>(['open', 'draft', 'merged', 'closed']);

/**
 * The channel's PR status from the latest PR, only in values Slack accepts.
 * An open or draft PR with a merge conflict is blocked: it needs someone.
 */
export function slackPrStatusFor(
  status: string | null | undefined,
  mergeabilityStatus?: string | null,
): SlackCodeChannelPrStatus | undefined {
  if (!status || !SLACK_PR_STATUSES.has(status)) return undefined;
  if (
    (status === 'open' || status === 'draft') &&
    mergeabilityStatus === 'conflicting'
  ) {
    return 'blocked';
  }
  return status as SlackCodeChannelPrStatus;
}

/** Repository web URL from a PR/MR URL on any supported provider. */
function repositoryUrlFromPullRequestUrl(prUrl: string): string | null {
  const markers = [
    '/pull/',
    '/-/merge_requests/',
    '/pulls/',
    '/pullrequest/',
    '/pull-requests/',
  ];
  for (const marker of markers) {
    const index = prUrl.indexOf(marker);
    if (index > 0) return prUrl.slice(0, index);
  }
  return null;
}

async function buildCodeChannelState(params: {
  taskId: string;
  headBranch: string | null;
}): Promise<{
  items: SlackCodeChannelContextBarItem[];
  prStatus: SlackCodeChannelPrStatus | undefined;
  pullRequestTabs: CodeChannelPullRequestTab[];
}> {
  const pullRequests = await db
    .select({
      prUrl: taskPullRequests.prUrl,
      prNumber: taskPullRequests.prNumber,
      repository: taskPullRequests.repository,
      status: taskPullRequests.status,
      mergeabilityStatus: taskPullRequests.mergeabilityStatus,
    })
    .from(taskPullRequests)
    .where(eq(taskPullRequests.taskId, params.taskId))
    .orderBy(desc(taskPullRequests.createdAt))
    .limit(SLACK_CODE_CHANNEL_MAX_PR_TABS * 2);
  const pullRequest = pullRequests[0];

  const [run] = await db
    .select({ payload: taskRuns.payload })
    .from(taskRuns)
    .where(eq(taskRuns.taskId, params.taskId))
    .orderBy(desc(taskRuns.createdAt), desc(taskRuns.id))
    .limit(1);
  const payloadRepo = (run?.payload as { repo?: unknown } | null)?.repo;

  const items: SlackCodeChannelContextBarItem[] = [];
  const repository =
    pullRequest?.repository ??
    (typeof payloadRepo === 'string' &&
    payloadRepo !== ALL_REPOSITORIES &&
    payloadRepo !== NO_REPOSITORIES
      ? payloadRepo
      : null);
  const repositoryUrl = pullRequest
    ? repositoryUrlFromPullRequestUrl(pullRequest.prUrl)
    : null;
  if (repository) {
    items.push({
      key: 'repo',
      label: repository,
      icon: 'folder',
      ...(repositoryUrl ? { url: repositoryUrl } : {}),
    });
  }
  if (params.headBranch) {
    items.push({
      key: 'branch',
      label: params.headBranch,
      icon: 'branch',
      ...(repositoryUrl
        ? {
            url: `${repositoryUrl}/tree/${params.headBranch
              .split('/')
              .map(encodeURIComponent)
              .join('/')}`,
          }
        : {}),
    });
  }
  if (pullRequest) {
    items.push({
      key: 'pr',
      label: pullRequest.prNumber
        ? `PR #${pullRequest.prNumber}`
        : 'Pull request',
      icon: 'hierarchy',
      url: pullRequest.prUrl,
    });
  }
  const previewUrl = await resolveThreadReplyLivePreviewUrl(params.taskId);
  if (previewUrl) {
    items.push({
      key: 'preview',
      label: 'Preview',
      icon: 'globe',
      url: previewUrl,
    });
  }
  return {
    items,
    prStatus: slackPrStatusFor(
      pullRequest?.status,
      pullRequest?.mergeabilityStatus,
    ),
    pullRequestTabs: pullRequestTabsFor(pullRequests),
  };
}

/** Cuts a unified diff at a file boundary so it fits Slack's view limit. */
export function fitDiffForSlack(diff: string): string {
  if (Buffer.byteLength(diff, 'utf8') <= SLACK_CODE_CHANNEL_DIFF_MAX_BYTES) {
    return diff;
  }
  const files = diff.split(/(?=^diff --git )/m);
  let fitted = '';
  for (const file of files) {
    if (
      Buffer.byteLength(fitted + file, 'utf8') >
      SLACK_CODE_CHANNEL_DIFF_MAX_BYTES
    ) {
      break;
    }
    fitted += file;
  }
  return fitted;
}

/**
 * Keeps a task's code channel in step with the task: session status, the
 * context bar (repo, branch, PR, preview), the PR status, a tab per GitHub
 * pull request and, when the sandbox sends one,
 * the diff in the Code tab. Best effort and idempotent; returns whether the
 * task has a code channel at all so the sandbox knows to send diffs.
 */
/** Slack caps an html view at 1,000,000 bytes (content_too_large). */
export const SLACK_CODE_CHANNEL_HTML_MAX_BYTES = 1_000_000;

/** Why an HTML document can't become a tab, or null when it can. */
export function codeChannelHtmlProblem(html: string): string | null {
  if (!html.trim()) return 'The HTML is empty.';
  if (Buffer.byteLength(html, 'utf8') > SLACK_CODE_CHANNEL_HTML_MAX_BYTES) {
    return 'The HTML is over Slack’s 1 MB limit for a tab.';
  }
  if (!/^\s*(<!doctype html|<html[\s>])/i.test(html)) {
    return 'Slack needs a full, self-contained HTML document (starting with <!doctype html> or <html>).';
  }
  return null;
}

/** A tab key from a file path or name: stable, short, and readable. */
export function codeChannelHtmlViewKey(source: string): string {
  return source.trim().replace(/^\.?\/+/, '').slice(0, 200) || 'page.html';
}

async function findActiveSlackCodeChannelForTask(taskId: string) {
  const [row] = await db
    .select({
      channel: slackCodeChannels,
      botAccessToken: slackInstallations.botAccessToken,
    })
    .from(slackCodeChannels)
    .innerJoin(
      slackInstallations,
      eq(slackInstallations.id, slackCodeChannels.slackInstallationId),
    )
    .innerJoin(
      tasks,
      and(
        eq(tasks.slackChannelId, slackCodeChannels.channelId),
        eq(tasks.slackThreadTs, slackCodeChannels.anchorTs),
      ),
    )
    .where(
      and(
        eq(tasks.id, taskId),
        isNull(slackCodeChannels.archivedAt),
        eq(slackInstallations.isActive, true),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Shows an HTML document as its own tab in the task's Slack code channel, so
 * the team can open a report, plan or static mockup without leaving Slack.
 */
export async function showSlackCodeChannelHtmlForTask(params: {
  taskId: string;
  viewKey: string;
  name?: string;
  html: string;
}): Promise<
  | { codeChannel: false }
  | { codeChannel: true; shown: true; viewId: string | null }
  | { codeChannel: true; shown: false; error: string }
> {
  const problem = codeChannelHtmlProblem(params.html);
  const row = await findActiveSlackCodeChannelForTask(params.taskId);
  if (!row) return { codeChannel: false };
  if (problem) return { codeChannel: true, shown: false, error: problem };

  const result = await new SlackNotifier(
    row.botAccessToken,
  ).setCodeChannelHtmlTab({
    channelId: row.channel.channelId,
    viewKey: codeChannelHtmlViewKey(params.viewKey),
    ...(params.name ? { name: params.name } : {}),
    html: params.html,
  });
  return result.ok
    ? { codeChannel: true, shown: true, viewId: result.viewId }
    : { codeChannel: true, shown: false, error: result.error };
}

/** Slack caps canvas markdown at 1 MiB (1,048,576 characters). */
export const SLACK_CANVAS_MARKDOWN_MAX_CHARS = 1_048_576;

/**
 * Shows markdown as a Slack canvas in its own tab of the task's code channel.
 * The team can read and comment; only Kojo edits it. The same title updates
 * the same canvas.
 */
export async function showSlackCodeChannelCanvasForTask(params: {
  taskId: string;
  title: string;
  markdown: string;
}): Promise<
  | { codeChannel: false }
  | { codeChannel: true; shown: true; viewId: string | null; updated: boolean }
  | { codeChannel: true; shown: false; error: string }
> {
  const row = await findActiveSlackCodeChannelForTask(params.taskId);
  if (!row) return { codeChannel: false };

  const title = params.title.trim();
  if (!title) {
    return { codeChannel: true, shown: false, error: 'The title is empty.' };
  }
  if (!params.markdown.trim()) {
    return { codeChannel: true, shown: false, error: 'The markdown is empty.' };
  }
  if (params.markdown.length > SLACK_CANVAS_MARKDOWN_MAX_CHARS) {
    return {
      codeChannel: true,
      shown: false,
      error: 'The markdown is over Slack’s 1 MB limit for a canvas.',
    };
  }

  const result = await new SlackNotifier(
    row.botAccessToken,
  ).setCodeChannelCanvasTab({
    channelId: row.channel.channelId,
    title,
    markdown: params.markdown,
  });
  return result.ok
    ? {
        codeChannel: true,
        shown: true,
        viewId: result.viewId,
        updated: result.updated,
      }
    : { codeChannel: true, shown: false, error: result.error };
}

export async function syncSlackCodeChannelForTask(params: {
  taskId: string;
  status?: CodeChannelTurnStatus;
  headBranch?: string;
  diff?: { content: string; baseBranch?: string; headBranch?: string };
}): Promise<{ codeChannel: boolean }> {
  // Every task launched in the channel is bound to it through its Slack
  // channel and thread, not only the task that opened it.
  const row = await findActiveSlackCodeChannelForTask(params.taskId);
  if (!row) return { codeChannel: false };

  const { channel } = row;
  const slack = new SlackNotifier(row.botAccessToken);
  const updates: Partial<typeof slackCodeChannels.$inferInsert> = {};

  try {
    const sessionStatus = params.status
      ? SESSION_STATUS_BY_TURN[params.status]
      : undefined;
    if (sessionStatus && sessionStatus !== channel.lastSessionStatus) {
      const result = await slack.setAgentSessionStatus({
        channel: channel.channelId,
        threadTs: channel.anchorTs,
        status: sessionStatus,
      });
      if (result.ok) updates.lastSessionStatus = sessionStatus;
    }

    const headBranch =
      params.headBranch ?? params.diff?.headBranch ?? channel.headBranch;
    if (headBranch && headBranch !== channel.headBranch) {
      updates.headBranch = headBranch;
    }

    const { items, prStatus, pullRequestTabs } = await buildCodeChannelState({
      taskId: params.taskId,
      headBranch: headBranch ?? null,
    });
    // One hash covers the bar, the PR status and the PR tabs, so a change to
    // any of them resends all three and a failed call is retried next sync.
    const contextBarHash = createHash('sha256')
      .update(JSON.stringify({ items, prStatus, pullRequestTabs }))
      .digest('hex');
    if (items.length > 0 && contextBarHash !== channel.contextBarHash) {
      let synced = await slack.setCodeChannelContextBar({
        channelId: channel.channelId,
        items,
        ...(prStatus ? { prStatus } : {}),
      });
      for (const tab of pullRequestTabs) {
        synced =
          (await slack.setCodeChannelPullRequestTab({
            channelId: channel.channelId,
            viewKey: tab.viewKey,
            prUrl: tab.prUrl,
          })) && synced;
      }
      if (synced) updates.contextBarHash = contextBarHash;
    }

    const diff = params.diff ? fitDiffForSlack(params.diff.content) : '';
    if (diff.trim()) {
      await slack.setCodeChannelDiff({
        channelId: channel.channelId,
        diff,
        ...(params.diff?.baseBranch
          ? { baseBranch: params.diff.baseBranch }
          : {}),
        ...(headBranch ? { headBranch } : {}),
      });
    }
  } catch (error) {
    console.warn(
      `[SlackCodeChannels] Sync failed for task ${params.taskId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (Object.keys(updates).length > 0) {
    await db
      .update(slackCodeChannels)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(slackCodeChannels.id, channel.id));
  }
  return { codeChannel: true };
}

/**
 * Brings the code channels of these tasks up to date after their pull
 * requests changed outside a task turn (merged, closed, reopened, ready for
 * review, or a merge conflict appeared or cleared). Best effort.
 */
export async function syncSlackCodeChannelsForTasks(
  taskIds: readonly string[],
): Promise<void> {
  for (const taskId of [...new Set(taskIds)].sort()) {
    try {
      await syncSlackCodeChannelForTask({ taskId });
    } catch (error) {
      console.warn(
        `[SlackCodeChannels] PR status sync failed for task ${taskId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
