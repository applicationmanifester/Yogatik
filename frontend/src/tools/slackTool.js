/**
 * Slack tool — send messages to channels/users via Slack Web API.
 * Requires SLACK_BOT_TOKEN env var (Bot token starting with xoxb-).
 */
import { WebClient } from '@slack/web-api';

const clients = new Map();

function getClient(ctx) {
  const token = ctx?.slackToken || globalThis.process?.env?.SLACK_BOT_TOKEN;
  if (!token) {
    throw new Error('SLACK_BOT_TOKEN not configured — set SLACK_BOT_TOKEN env var or pass slackToken in context');
  }
  if (!clients.has(token)) {
    clients.set(token, new WebClient(token));
  }
  return clients.get(token);
}

export const slackTool = {
  schema: {
    type: 'function',
    function: {
      name: 'slack_message',
      description: 'Send a message to a Slack channel or user. Supports plain text and block-kit blocks.',
      parameters: {
        type: 'object',
        properties: {
          channel: { type: 'string', description: 'Slack channel ID or name (e.g., #general or C123456)' },
          text: { type: 'string', description: 'Message text (plain text fallback)' },
          blocks: { type: 'array', description: 'Slack Block Kit blocks array', items: {}, default: [] },
          threadTs: { type: 'string', description: 'Thread timestamp to reply in a thread' },
          username: { type: 'string', description: 'Bot username override' },
          iconEmoji: { type: 'string', description: 'Bot emoji override (e.g., :robot_face:)' },
        },
        required: ['channel', 'text'],
      },
    },
  },
  execute: async ({ channel, text, blocks = [], threadTs, username, iconEmoji }, ctx) => {
    const slack = getClient(ctx);
    const res = await slack.chat.postMessage({
      channel,
      text,
      ...(blocks.length > 0 ? { blocks } : {}),
      ...(threadTs ? { thread_ts: threadTs } : {}),
      ...(username ? { username } : {}),
      ...(iconEmoji ? { icon_emoji: iconEmoji } : {}),
    });
    return { success: true, ts: res.ts, channel: res.channel };
  },
};
