/**
 * Twilio tool — SMS and voice via Twilio API.
 * Requires TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN env vars.
 * Supports sending SMS messages and making voice calls.
 */
import twilio from 'twilio';

const clients = new Map();

function getClient(ctx) {
  const accountSid = ctx?.twilioAccountSid || globalThis.process?.env?.TWILIO_ACCOUNT_SID;
  const authToken = ctx?.twilioAuthToken || globalThis.process?.env?.TWILIO_AUTH_TOKEN;
  if (!accountSid || !authToken) {
    throw new Error('TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN not configured — set env vars or pass in context');
  }
  const key = `${accountSid}:${authToken}`;
  if (!clients.has(key)) {
    clients.set(key, twilio(accountSid, authToken));
  }
  return clients.get(key);
}

export const twilioTool = {
  schema: {
    type: 'function',
    function: {
      name: 'twilio_message',
      description: 'Send SMS or make a voice call via Twilio.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'Twilio action: send_sms | make_call' },
          to: { type: 'string', description: 'Recipient phone number (E.164 format, e.g., +919876543210)' },
          from: { type: 'string', description: 'Sender Twilio phone number (E.164 format)' },
          body: { type: 'string', description: 'SMS message body (for send_sms)' },
          url: { type: 'string', description: 'TwiML URL for voice call (for make_call)' },
        },
        required: ['action', 'to', 'from'],
      },
    },
  },
  execute: async ({ action, to, from, body, url }, ctx) => {
    const client = getClient(ctx);

    switch (action) {
      case 'send_sms': {
        if (!body) throw new Error('body is required for send_sms');
        const message = await client.messages.create({ body, from, to });
        return { success: true, sid: message.sid, status: message.status, to };
      }
      case 'make_call': {
        if (!url) throw new Error('url (TwiML) required for make_call');
        const call = await client.calls.create({ url, from, to });
        return { success: true, sid: call.sid, status: call.status, to };
      }
      default:
        throw new Error(`Unknown Twilio action: ${action}`);
    }
  },
};
