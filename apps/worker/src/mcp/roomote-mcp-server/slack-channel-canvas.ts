import { createClient } from '@roomote/sdk/client';

import { buildApiHeaders } from './api-client.js';
import { getArtifactConfig } from './config.js';
import { catchError, errorResult, successResult } from './tool-result.js';
import type { ToolResult } from './types.js';

export const SHOW_CANVAS_IN_SLACK_CHANNEL_TAB_TOOL_NAME =
  'show_canvas_in_slack_channel_tab';

type ShowCanvasInSlackChannelTabInput = {
  title?: string;
  markdown?: string;
};

type Deps = {
  createClient: typeof createClient;
};

const defaultDeps: Deps = { createClient };

function currentRunId(): number | null {
  const runId = Number(process.env.ROOMOTE_TASK_RUN_ID);
  return Number.isInteger(runId) && runId > 0 ? runId : null;
}

/**
 * Shows markdown as a Slack canvas in its own tab of the task's code channel.
 * The sandbox only sends the text; Slack credentials stay on the server.
 */
export async function handleShowCanvasInSlackChannelTab(
  input: ShowCanvasInSlackChannelTabInput,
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
  const title = input.title?.trim() ?? '';
  const markdown = input.markdown ?? '';
  if (!title) return errorResult('Pass a title for the canvas.');
  if (title.length > 80) {
    return errorResult('The title must be 80 characters or fewer.');
  }
  if (!markdown.trim()) return errorResult('Pass the canvas markdown.');

  try {
    const client = deps.createClient({
      url: config.platformApiUrl,
      headers: () => buildApiHeaders(config),
    });
    const result = await client.taskRuns.showSlackCodeChannelCanvas.mutate({
      runId,
      title,
      markdown,
    });

    if (!result.codeChannel) {
      return errorResult(
        'This task is not running in a Slack code channel, so there is no channel to add a canvas to.',
      );
    }
    if (!result.shown) {
      return errorResult(`Slack did not show the canvas: ${result.error}`);
    }
    return successResult({
      shown: true,
      updated: result.updated,
      note: result.updated
        ? 'The canvas tab with this title now has the new text.'
        : 'The canvas is now a tab in the code channel. The team can comment on it; only you can edit it. Calling again with the same title updates it.',
    });
  } catch (error) {
    return catchError(error);
  }
}
