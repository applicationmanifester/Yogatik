/**
 * Stripe tool — payments and checkout via Stripe API.
 * Requires STRIPE_SECRET_KEY env var.
 * Supports creating payment intents, customers, checkout sessions, and retrieving payment status.
 */
import Stripe from 'stripe';

const clients = new Map();

function getClient(ctx) {
  const key = ctx?.stripeSecretKey || globalThis.process?.env?.STRIPE_SECRET_KEY;
  if (!key) {
    throw new Error('STRIPE_SECRET_KEY not configured — set STRIPE_SECRET_KEY env var or pass stripeSecretKey in context');
  }
  if (!clients.has(key)) {
    clients.set(key, new Stripe(key, { apiVersion: '2024-06-20' }));
  }
  return clients.get(key);
}

export const stripeTool = {
  schema: {
    type: 'function',
    function: {
      name: 'stripe_payment',
      description: 'Stripe payment operations: create payment intent, create customer, create checkout session, retrieve payment intent.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'Stripe action: create_payment_intent | create_customer | create_checkout_session | retrieve_payment_intent' },
          amount: { type: 'number', description: 'Amount in smallest currency unit (e.g., paise for INR)' },
          currency: { type: 'string', description: 'Currency code (e.g., inr, usd)', default: 'inr' },
          customerEmail: { type: 'string', description: 'Customer email (for create_customer)' },
          customerName: { type: 'string', description: 'Customer name (for create_customer)' },
          successUrl: { type: 'string', description: 'Success redirect URL (for checkout session)' },
          cancelUrl: { type: 'string', description: 'Cancel redirect URL (for checkout session)' },
          paymentIntentId: { type: 'string', description: 'Payment Intent ID (for retrieve)' },
          metadata: { type: 'object', description: 'Metadata key-value pairs', default: {} },
        },
        required: ['action'],
      },
    },
  },
  execute: async ({ action, amount, currency = 'inr', customerEmail, customerName, successUrl, cancelUrl, paymentIntentId, metadata = {} }, ctx) => {
    const stripe = getClient(ctx);

    switch (action) {
      case 'create_payment_intent': {
        if (!amount) throw new Error('amount is required for create_payment_intent');
        const pi = await stripe.paymentIntents.create({
          amount,
          currency,
          metadata,
        });
        return { success: true, id: pi.id, clientSecret: pi.client_secret, status: pi.status };
      }
      case 'create_customer': {
        if (!customerEmail) throw new Error('customerEmail is required for create_customer');
        const customer = await stripe.customers.create({
          email: customerEmail,
          name: customerName,
          metadata,
        });
        return { success: true, id: customer.id };
      }
      case 'create_checkout_session': {
        if (!successUrl || !cancelUrl) throw new Error('successUrl and cancelUrl required for create_checkout_session');
        const session = await stripe.checkout.sessions.create({
          payment_method_types: ['card'],
          line_items: amount ? [{ price_data: { currency, product_data: { name: 'AI Agent Payment' }, unit_amount: amount }, quantity: 1 }] : [],
          mode: amount ? 'payment' : 'setup',
          success_url: successUrl,
          cancel_url: cancelUrl,
          customer_email: customerEmail,
          metadata,
        });
        return { success: true, id: session.id, url: session.url };
      }
      case 'retrieve_payment_intent': {
        if (!paymentIntentId) throw new Error('paymentIntentId required for retrieve_payment_intent');
        const pi = await stripe.paymentIntents.retrieve(paymentIntentId);
        return { success: true, id: pi.id, status: pi.status, amount: pi.amount, currency: pi.currency };
      }
      default:
        throw new Error(`Unknown Stripe action: ${action}`);
    }
  },
};
