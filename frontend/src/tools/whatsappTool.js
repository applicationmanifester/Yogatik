/**
 * WhatsApp tool — send messages via WhatsApp Business API (Meta Graph API).
 * Requires WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID environment variables.
 */
export const whatsappTool = {
  schema: {
    type: 'function',
    function: {
      name: 'whatsapp_send',
      description: 'Send a WhatsApp message via WhatsApp Business API (Meta Graph API v18.0). Supports text and template messages.',
      parameters: {
        type: 'object',
        properties: {
          to: { type: 'string', description: 'Recipient phone number in international format (e.g. +919876543210)' },
          message: { type: 'string', description: 'Text message body' },
          templateName: { type: 'string', description: 'Optional Meta-approved template name (for template messages)' },
          templateParams: { type: 'array', description: 'Template body parameters', items: { type: 'string' }, default: [] },
        },
        required: ['to'],
      },
    },
  },
  execute: async ({ to, message, templateName = null, templateParams = [] }, ctx) => {
    const accessToken = ctx?.whatsappToken || globalThis.process?.env?.WHATSAPP_TOKEN;
    const phoneNumberId = ctx?.whatsappPhoneNumberId || globalThis.process?.env?.WHATSAPP_PHONE_NUMBER_ID;

    if (!accessToken || !phoneNumberId) {
      throw new Error('WhatsApp Business API credentials not configured — set WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID');
    }

    const normalizedTo = to.startsWith('+') ? to.slice(1) : to;

    const payload = {
      messaging_product: 'whatsapp',
      to: normalizedTo,
      type: templateName ? 'template' : 'text',
    };

    if (templateName) {
      payload.template = {
        name: templateName,
        language: { code: 'en_IN' },
        components: templateParams.length > 0
          ? [{ type: 'body', parameters: templateParams.map((p) => ({ type: 'text', text: p })) }]
          : [],
      };
    } else {
      if (!message) {
        throw new Error('message is required when not using a template');
      }
      payload.text = { body: message };
    }

    const res = await fetch(`https://graph.facebook.com/v18.0/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`WhatsApp API error ${res.status}: ${errText}`);
    }

    return await res.json();
  },
};
