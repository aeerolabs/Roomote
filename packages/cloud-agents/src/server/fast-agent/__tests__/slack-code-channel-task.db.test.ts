import {
  db,
  eq,
  slackCodeChannels,
  slackInstallationFactory,
  slackInstallations,
  taskFactory,
  tasks,
  userFactory,
} from '@roomote/db/server';

import { resolveSlackCodeChannelTaskId } from '../slack-code-channel-task';

describe('resolveSlackCodeChannelTaskId', () => {
  let installationId: string;
  let channelId: string;
  const anchorTs = '1796671005.488969';

  beforeEach(async () => {
    const user = await userFactory.create();
    const teamId = `TONE${Date.now()}${Math.floor(Math.random() * 1_000)}`;
    channelId = `CONE${Date.now()}${Math.floor(Math.random() * 1_000)}`;
    const installation = await slackInstallationFactory.create({
      teamId,
      installedByUserId: user.id,
    });
    installationId = installation.id;
    await db.insert(slackCodeChannels).values({
      slackInstallationId: installationId,
      teamId,
      channelId,
      sessionId: `roomote-${channelId}`,
      anchorTs,
      originChannelId: 'CORIGIN',
      originMessageTs: '1796670636.097549',
    });
  });

  afterEach(async () => {
    await db
      .delete(slackInstallations)
      .where(eq(slackInstallations.id, installationId));
  });

  async function bindTask(createdAt: Date) {
    const task = await taskFactory.create({ title: 'Notion card' });
    await db
      .update(tasks)
      .set({ slackChannelId: channelId, slackThreadTs: anchorTs, createdAt })
      .where(eq(tasks.id, task.id));
    return task.id;
  }

  it("returns the channel's newest task", async () => {
    await bindTask(new Date('2026-12-07T19:16:47Z'));
    const newest = await bindTask(new Date('2026-12-07T19:33:01Z'));

    await expect(resolveSlackCodeChannelTaskId(channelId)).resolves.toBe(
      newest,
    );
  });

  it('returns null for an archived channel, a channel with no task, or another channel', async () => {
    await expect(resolveSlackCodeChannelTaskId(channelId)).resolves.toBeNull();
    await expect(
      resolveSlackCodeChannelTaskId('CNOTACODECHANNEL'),
    ).resolves.toBeNull();

    await bindTask(new Date());
    await db
      .update(slackCodeChannels)
      .set({ archivedAt: new Date() })
      .where(eq(slackCodeChannels.channelId, channelId));
    await expect(resolveSlackCodeChannelTaskId(channelId)).resolves.toBeNull();
  });
});
