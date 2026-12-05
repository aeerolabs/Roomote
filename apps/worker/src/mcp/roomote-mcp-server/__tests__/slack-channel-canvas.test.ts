import { handleShowCanvasInSlackChannelTab } from '../slack-channel-canvas';

const originalEnv = { ...process.env };
const markdown = '# Migration plan\n\n- [ ] Back up the table\n';

function makeDeps(result: unknown) {
  const mutate = vi.fn().mockResolvedValue(result);
  const createClient = vi.fn().mockReturnValue({
    taskRuns: { showSlackCodeChannelCanvas: { mutate } },
  });
  return { mutate, deps: { createClient: createClient as never } };
}

function parse(result: { content: Array<{ type: string; text?: string }> }) {
  return JSON.parse(result.content[0]?.text ?? '{}') as Record<string, unknown>;
}

describe('show_canvas_in_slack_channel_tab', () => {
  beforeEach(() => {
    process.env.ROOMOTE_TASK_RUN_ID = '42';
    process.env.ROOMOTE_CLOUD_TOKEN = 'run-token';
    process.env.ROOMOTE_PLATFORM_API_URL = 'https://platform.example.com';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('sends the title and markdown as this run', async () => {
    const { deps, mutate } = makeDeps({
      codeChannel: true,
      shown: true,
      viewId: 'V1',
      updated: false,
    });

    const result = await handleShowCanvasInSlackChannelTab(
      { title: ' Migration plan ', markdown },
      deps,
    );

    expect(mutate).toHaveBeenCalledWith({
      runId: 42,
      title: 'Migration plan',
      markdown,
    });
    expect(parse(result)).toMatchObject({ success: true, shown: true });
  });

  it('says so when the task is not in a code channel', async () => {
    const { deps } = makeDeps({ codeChannel: false });

    const result = await handleShowCanvasInSlackChannelTab(
      { title: 'Plan', markdown },
      deps,
    );

    expect(parse(result).success).toBe(false);
    expect(result.content[0]?.text).toContain(
      'not running in a Slack code channel',
    );
  });

  it('needs a title and markdown', async () => {
    const { deps, mutate } = makeDeps({ codeChannel: true, shown: true });

    for (const input of [
      { markdown },
      { title: '  ', markdown },
      { title: 'Plan' },
      { title: 'Plan', markdown: '   ' },
      { title: 'x'.repeat(81), markdown },
    ]) {
      const result = await handleShowCanvasInSlackChannelTab(input, deps);
      expect(parse(result).success).toBe(false);
    }
    expect(mutate).not.toHaveBeenCalled();
  });
});
