import {
  and,
  db,
  desc,
  eq,
  isNull,
  slackCodeChannels,
  tasks,
} from '@roomote/db/server';

/**
 * The task a Slack code channel's follow-ups go to: the newest task bound to
 * the channel's session thread. Null when the channel is not an open code
 * channel or has no task yet.
 */
export async function resolveSlackCodeChannelTaskId(
  channelId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ taskId: tasks.id })
    .from(slackCodeChannels)
    .innerJoin(
      tasks,
      and(
        eq(tasks.slackChannelId, slackCodeChannels.channelId),
        eq(tasks.slackThreadTs, slackCodeChannels.anchorTs),
      ),
    )
    .where(
      and(
        eq(slackCodeChannels.channelId, channelId),
        isNull(slackCodeChannels.archivedAt),
      ),
    )
    .orderBy(desc(tasks.createdAt))
    .limit(1);
  return row?.taskId ?? null;
}
