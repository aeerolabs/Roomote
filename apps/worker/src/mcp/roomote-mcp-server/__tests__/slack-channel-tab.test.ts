import { handleShowInSlackChannelTab } from '../slack-channel-tab';

const originalEnv = { ...process.env };
const page = '<!doctype html><html><body><h1>Test summary</h1></body></html>';

function makeDeps(result: unknown) {
  const mutate = vi.fn().mockResolvedValue(result);
  const createClient = vi.fn().mockReturnValue({
    taskRuns: { showSlackCodeChannelHtml: { mutate } },
  });
  return {
    mutate,
    createClient,
    deps: {
      createClient: createClient as never,
      readFile: vi.fn().mockResolvedValue(page),
      fileSize: vi.fn().mockResolvedValue(page.length),
    },
  };
}

function parse(result: { content: Array<{ type: string; text?: string }> }) {
  return JSON.parse(result.content[0]?.text ?? '{}') as Record<string, unknown>;
}

describe('show_in_slack_channel_tab', () => {
  beforeEach(() => {
    process.env.ROOMOTE_TASK_RUN_ID = '42';
    process.env.ROOMOTE_CLOUD_TOKEN = 'run-token';
    process.env.ROOMOTE_PLATFORM_API_URL = 'https://platform.example.com';
    process.env.ROOMOTE_WORKSPACE_PATH = '/workspace';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('reads the file from the workspace and sends it as this run', async () => {
    const { deps, mutate } = makeDeps({
      codeChannel: true,
      shown: true,
      viewId: 'V1',
    });

    const result = await handleShowInSlackChannelTab(
      { path: 'reports/tests.html', name: 'Test summary' },
      deps,
    );

    expect(deps.readFile).toHaveBeenCalledWith('/workspace/reports/tests.html');
    expect(mutate).toHaveBeenCalledWith({
      runId: 42,
      viewKey: 'reports/tests.html',
      name: 'Test summary',
      html: page,
    });
    expect(parse(result)).toMatchObject({ success: true, shown: true });
  });

  it('refuses a file over Slack’s 1 MB limit without sending it', async () => {
    const { deps, mutate } = makeDeps({ codeChannel: true, shown: true });
    deps.fileSize.mockResolvedValue(1_000_001);

    const result = await handleShowInSlackChannelTab(
      { path: 'big.html' },
      deps,
    );

    expect(mutate).not.toHaveBeenCalled();
    expect(parse(result).success).toBe(false);
  });

  it('says so when the task is not in a code channel', async () => {
    const { deps } = makeDeps({ codeChannel: false });

    const result = await handleShowInSlackChannelTab({ html: page }, deps);

    expect(parse(result).success).toBe(false);
    expect(result.content[0]?.text).toContain('not running in a Slack code channel');
  });

  it('needs exactly one of path or html', async () => {
    const { deps, mutate } = makeDeps({ codeChannel: true, shown: true });

    const result = await handleShowInSlackChannelTab({}, deps);

    expect(mutate).not.toHaveBeenCalled();
    expect(parse(result).success).toBe(false);
  });
});
