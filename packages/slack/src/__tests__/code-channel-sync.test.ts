vi.mock('@roomote/db/server', () => ({ db: {} }));
vi.mock('@roomote/communication', () => ({
  resolveThreadReplyLivePreviewUrl: vi.fn(),
}));

import {
  codeChannelHtmlProblem,
  codeChannelHtmlViewKey,
  fitDiffForSlack,
  githubPullRequestTab,
  pullRequestTabsFor,
  SLACK_CODE_CHANNEL_DIFF_MAX_BYTES,
  slackPrStatusFor,
} from '../code-channel-sync';

function fileDiff(name: string, bytes: number): string {
  const header = `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -0,0 +1 @@\n+`;
  return `${header}${'x'.repeat(Math.max(0, bytes - header.length - 1))}\n`;
}

describe('fitDiffForSlack', () => {
  it('passes a diff under the limit through unchanged', () => {
    const diff = fileDiff('a.ts', 1_000);
    expect(fitDiffForSlack(diff)).toBe(diff);
  });

  it('drops whole files from the end to fit Slack’s view limit', () => {
    const half = Math.floor(SLACK_CODE_CHANNEL_DIFF_MAX_BYTES / 2) - 10;
    const first = fileDiff('a.ts', half);
    const second = fileDiff('b.ts', half);
    const third = fileDiff('c.ts', half);

    const fitted = fitDiffForSlack(first + second + third);

    expect(fitted).toBe(first + second);
    expect(Buffer.byteLength(fitted, 'utf8')).toBeLessThanOrEqual(
      SLACK_CODE_CHANNEL_DIFF_MAX_BYTES,
    );
  });
});

describe('githubPullRequestTab', () => {
  it('keys a github.com pull request by owner/repo#number', () => {
    expect(
      githubPullRequestTab('https://github.com/acme/web/pull/42/files'),
    ).toEqual({
      viewKey: 'acme/web#42',
      prUrl: 'https://github.com/acme/web/pull/42',
    });
  });

  it('gives no tab for other providers, which Slack cannot read', () => {
    expect(
      githubPullRequestTab('https://gitlab.com/acme/web/-/merge_requests/7'),
    ).toBeNull();
    expect(
      githubPullRequestTab('https://github.example.com/acme/web/pull/42'),
    ).toBeNull();
  });
});

describe('pullRequestTabsFor', () => {
  it('orders tabs oldest first, once per PR, at most ten', () => {
    const newestFirst = Array.from({ length: 12 }, (_, index) => ({
      prUrl: `https://github.com/acme/web/pull/${12 - index}`,
    }));
    newestFirst.splice(1, 0, { prUrl: 'https://github.com/acme/web/pull/12' });

    const tabs = pullRequestTabsFor(newestFirst);

    expect(tabs.map((tab) => tab.viewKey)).toEqual(
      Array.from({ length: 10 }, (_, index) => `acme/web#${index + 3}`),
    );
  });
});

describe('slackPrStatusFor', () => {
  it('passes through the statuses Slack accepts and drops the rest', () => {
    expect(slackPrStatusFor('draft')).toBe('draft');
    expect(slackPrStatusFor('merged')).toBe('merged');
    expect(slackPrStatusFor('Open')).toBeUndefined();
    expect(slackPrStatusFor(null)).toBeUndefined();
  });

  it('marks an open or draft PR with a merge conflict as blocked', () => {
    expect(slackPrStatusFor('open', 'conflicting')).toBe('blocked');
    expect(slackPrStatusFor('draft', 'conflicting')).toBe('blocked');
    expect(slackPrStatusFor('open', 'clean')).toBe('open');
    expect(slackPrStatusFor('merged', 'conflicting')).toBe('merged');
  });
});

describe('codeChannelHtmlProblem', () => {
  it('accepts a full HTML document under the limit', () => {
    expect(
      codeChannelHtmlProblem('<!DOCTYPE html><html><body>Hi</body></html>'),
    ).toBeNull();
    expect(codeChannelHtmlProblem('<html lang="en"><body/></html>')).toBeNull();
  });

  it('rejects empty, fragment and oversized HTML', () => {
    expect(codeChannelHtmlProblem('  ')).toMatch(/empty/);
    expect(codeChannelHtmlProblem('<div>fragment</div>')).toMatch(/full/);
    expect(
      codeChannelHtmlProblem(`<!doctype html>${'x'.repeat(1_000_000)}`),
    ).toMatch(/1 MB/);
  });
});

describe('codeChannelHtmlViewKey', () => {
  it('keys a tab by its path without a leading ./', () => {
    expect(codeChannelHtmlViewKey('./reports/tests.html')).toBe(
      'reports/tests.html',
    );
    expect(codeChannelHtmlViewKey('   ')).toBe('page.html');
  });
});
