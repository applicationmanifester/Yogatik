/**
 * Google OAuth helper for Gmail + Calendar integration.
 * Browser-native: no backend required. Tokens live in memory/context.
 */
import { google } from 'googleapis';

export const SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/calendar',
];

export function getGmailClient(ctx) {
  const oauth2Client = new google.auth.OAuth2(
    globalThis.process?.env?.GMAIL_CLIENT_ID,
    globalThis.process?.env?.GMAIL_CLIENT_SECRET,
    globalThis.process?.env?.GMAIL_REDIRECT_URI || 'urn:ietf:wg:oauth:2.0:oob'
  );
  if (ctx?.gmailTokens) {
    oauth2Client.setCredentials(ctx.gmailTokens);
  }
  return google.gmail({ version: 'v1', auth: oauth2Client });
}

export function getCalendarClient(ctx) {
  const oauth2Client = new google.auth.OAuth2(
    globalThis.process?.env?.GMAIL_CLIENT_ID,
    globalThis.process?.env?.GMAIL_CLIENT_SECRET,
    globalThis.process?.env?.GMAIL_REDIRECT_URI || 'urn:ietf:wg:oauth:2.0:oob'
  );
  if (ctx?.gmailTokens) {
    oauth2Client.setCredentials(ctx.gmailTokens);
  }
  return google.calendar({ version: 'v3', auth: oauth2Client });
}

export function getAuthUrl() {
  const oauth2Client = new google.auth.OAuth2(
    globalThis.process?.env?.GMAIL_CLIENT_ID,
    globalThis.process?.env?.GMAIL_CLIENT_SECRET,
    globalThis.process?.env?.GMAIL_REDIRECT_URI || 'urn:ietf:wg:oauth:2.0:oob'
  );
  return oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    prompt: 'consent',
  });
}

export async function getTokensFromCode(code) {
  const oauth2Client = new google.auth.OAuth2(
    globalThis.process?.env?.GMAIL_CLIENT_ID,
    globalThis.process?.env?.GMAIL_CLIENT_SECRET,
    globalThis.process?.env?.GMAIL_REDIRECT_URI || 'urn:ietf:wg:oauth:2.0:oob'
  );
  const { tokens } = await oauth2Client.getToken(code);
  return tokens;
}
