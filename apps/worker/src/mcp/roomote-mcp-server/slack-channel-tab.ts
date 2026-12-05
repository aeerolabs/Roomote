import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { createClient } from '@roomote/sdk/client';

import { buildApiHeaders } from './api-client.js';
import { getArtifactConfig } from './config.js';
import { catchError, errorResult, successResult } from './tool-result.js';
import type { ToolResult } from './types.js';

export const SHOW_IN_SLACK_CHANNEL_TAB_TOOL_NAME = 'show_in_slack_channel_tab';

/** Slack caps an html view at 1,000,000 bytes. */
const MAX_HTML_BYTES = 1_000_000;

type ShowInSlackChannelTabInput = {
  path?: string;
  html?: string;
  name?: string;
};

type Deps = {
  createClient: typeof createClient;
  readFile: (file: string) => Promise<string>;
  fileSize: (file: string) => Promise<number>;
};

const defaultDeps: Deps = {
  createClient,
  readFile: (file) => readFile(file, 'utf8'),
  fileSize: async (file) => (await stat(file)).size,
};

function currentRunId(): number | null {
  const runId = Number(process.env.ROOMOTE_TASK_RUN_ID);
  return Number.isInteger(runId) && runId > 0 ? runId : null;
}

/**
 * Shows an HTML document as its own tab in the task's Slack code channel.
 * The sandbox only sends the document; Slack credentials stay on the server.
 */
export async function handleShowInSlackChannelTab(
  input: ShowInSlackChannelTabInput,
  deps: Deps = defaultDeps,
): Promise<ToolResult> {
  const runId = currentRunId();
  if (!runId) {
    return errorResult('ROOMOTE_TASK_RUN_ID environment variable not set');
  }
  const config = getArtifactConfig();
  if (!config) {
    return errorResult('Roomote platform credentials are not available');
  }
  if (Boolean(input.path) === Boolean(input.html)) {
    return errorResult('Pass exactly one of path or html.');
  }

  try {
    let html = input.html ?? '';
    if (input.path) {
      const file = path.resolve(config.workspacePath ?? process.cwd(), input.path);
      if ((await deps.fileSize(file)) > MAX_HTML_BYTES) {
        return errorResult('The file is over Slack’s 1 MB limit for a tab.');
      }
      html = await deps.readFile(file);
    }

    const client = deps.createClient({
      url: config.platformApiUrl,
      headers: () => buildApiHeaders(config),
    });
    const name = input.name?.trim() || undefined;
    const result = await client.taskRuns.showSlackCodeChannelHtml.mutate({
      runId,
      viewKey: input.path ?? name ?? 'page.html',
      ...(name ? { name } : {}),
      html,
    });

    if (!result.codeChannel) {
      return errorResult(
        'This task is not running in a Slack code channel, so there is no channel to add a tab to.',
      );
    }
    if (!result.shown) {
      return errorResult(`Slack did not add the tab: ${result.error}`);
    }
    return successResult({
      shown: true,
      note: 'The page is now a tab in the code channel. Calling again with the same path or name updates that tab.',
    });
  } catch (error) {
    return catchError(error);
  }
}
