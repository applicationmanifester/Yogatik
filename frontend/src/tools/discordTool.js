/**
 * Discord tool — send messages via Discord Bot API.
 * Requires DISCORD_BOT_TOKEN env var.
 * Supports sending messages to channels and replying in threads.
 */
import { REST } from '@discordjs/rest';

const clients = new Map();

function getClient(ctx) {
  const token = ctx?.discordToken || globalThis.process?.env?.DISCORD_BOT_TOKEN;
  if (!token) {
    throw new Error('DISCORD_BOT_TOKEN not configured — set DISCORD_BOT_TOKEN env var or pass discordToken in context');
  }
  if (!clients.has(token)) {
    clients.set(token, new REST({ version: '10' }).setToken(token));
  }
  return clients.get(token);
}

export const discordTool = {
  schema: {
    type: 'function',
    function: {
      name: 'discord_message',
      description: 'Send a message to a Discord channel. Optionally reply in a thread.',
      parameters: {
        type: 'object',
        properties: {
          channelId: { type: 'string', description: 'Discord channel ID' },
          content: { type: 'string', description: 'Message content' },
          threadId: { type: 'string', description: 'Thread/parent message ID to reply in a thread' },
          tts: { type: 'boolean', description: 'Text-to-speech', default: false },
        },
        required: ['channelId', 'content'],
      },
    },
  },
  execute: async ({ channelId, content, threadId, tts = false }, ctx) => {
    const rest = getClient(ctx);

    const messageData = {
      content,
      tts,
      ...(threadId ? { message_reference: { message_id: threadId } } : {}),
    };

    // REST is all this message-sending tool needs. Importing the discord.js
    // client also pulls its optional gateway/WebSocket stack into Vite's
    // browser bundle, including the optional native zlib-sync module.
    const res = await rest.post(`/channels/${encodeURIComponent(channelId)}/messages`, { body: messageData });
    return { success: true, id: res.id, channelId: res.channel_id, timestamp: res.timestamp };
  },
};
