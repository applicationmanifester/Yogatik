/**
 * Gmail tool — send emails via Gmail API (Google OAuth2).
 * Requires Gmail OAuth credentials (GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REDIRECT_URI).
 * The user must authorize once via getAuthUrl() -> getTokensFromCode(code).
 */
import { getGmailClient } from './gmailOAuth.js';

function toBase64UrlUtf8(value) {
  const bytes = new TextEncoder().encode(String(value));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const gmailTool = {
  schema: {
    type: 'function',
    function: {
      name: 'gmail_send',
      description: 'Send an email via Gmail API. Requires user to have granted Gmail OAuth access (offline).',
      parameters: {
        type: 'object',
        properties: {
          to: { type: 'string', description: 'Recipient email address(es), comma-separated' },
          subject: { type: 'string', description: 'Email subject line' },
          body: { type: 'string', description: 'Email body text (plain text)' },
          htmlBody: { type: 'string', description: 'Optional HTML body (overrides plain body)' },
        },
        required: ['to', 'subject', 'body'],
      },
    },
  },
  execute: async ({ to, subject, body, htmlBody }, ctx) => {
    const gmail = getGmailClient(ctx);

    const emailLines = [
      `To: ${to}`,
      'Content-Type: text/html; charset=utf-8',
      'MIME-Version: 1.0',
      `Subject: ${subject}`,
      '',
      htmlBody || body,
    ];
    const rawEmail = emailLines.join('\n').trim();

    const encoded = toBase64UrlUtf8(rawEmail);

    const res = await gmail.users.messages.send({
      userId: 'me',
      requestBody: { raw: encoded },
    });

    return {
      success: true,
      messageId: res.data.id,
      threadId: res.data.threadId,
      to,
      subject,
    };
  },
};
