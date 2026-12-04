/**
 * Google Calendar tool — create and list calendar events via Google Calendar API.
 * Requires Google OAuth credentials (GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REDIRECT_URI).
 * The user must authorize once via getAuthUrl() -> getTokensFromCode(code).
 */
import { getCalendarClient } from './gmailOAuth.js';

export const googleCalendarTool = {
  schema: {
    type: 'function',
    function: {
      name: 'google_calendar',
      description: 'Create or list Google Calendar events. Time format: ISO 8601 (e.g. 2024-01-15T10:00:00+05:30).',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['create', 'list'], description: 'create a new event or list upcoming events' },
          summary: { type: 'string', description: 'Event title' },
          description: { type: 'string', description: 'Event description' },
          startDateTime: { type: 'string', description: 'Start time in ISO 8601 format' },
          endDateTime: { type: 'string', description: 'End time in ISO 8601 format' },
          timeZone: { type: 'string', description: 'Time zone (default Asia/Kolkata)', default: 'Asia/Kolkata' },
          maxResults: { type: 'number', description: 'Max events to list (default 10)', default: 10 },
        },
        required: ['action'],
      },
    },
  },
  execute: async ({ action, summary, description, startDateTime, endDateTime, timeZone = 'Asia/Kolkata', maxResults = 10 }, ctx) => {
    const calendar = getCalendarClient(ctx);

    if (action === 'create') {
      if (!summary || !startDateTime || !endDateTime) {
        throw new Error('summary, startDateTime, and endDateTime are required for create action');
      }
      const event = {
        summary,
        description,
        start: { dateTime: startDateTime, timeZone },
        end: { dateTime: endDateTime, timeZone },
      };
      const res = await calendar.events.insert({
        calendarId: 'primary',
        requestBody: event,
      });
      return {
        success: true,
        eventId: res.data.id,
        htmlLink: res.data.htmlLink,
        summary: res.data.summary,
        start: res.data.start,
        end: res.data.end,
      };
    }

    if (action === 'list') {
      const res = await calendar.events.list({
        calendarId: 'primary',
        timeMin: new Date().toISOString(),
        maxResults,
        singleEvents: true,
        orderBy: 'startTime',
      });
      return {
        success: true,
        events: (res.data.items || []).map((e) => ({
          id: e.id,
          summary: e.summary,
          description: e.description,
          start: e.start,
          end: e.end,
          htmlLink: e.htmlLink,
        })),
        count: res.data.items ? res.data.items.length : 0,
      };
    }

    throw new Error(`Unknown calendar action: ${action}`);
  },
};
