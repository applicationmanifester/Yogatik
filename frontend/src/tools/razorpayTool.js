/**
 * Razorpay tool — India payment gateway integration.
 * Create orders, verify payments, fetch orders/payments.
 * Requires RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET env vars.
 */
import Razorpay from 'razorpay';
import crypto from 'crypto';

const instances = new Map();

function getInstance(ctx) {
  const keyId = ctx?.razorpayKeyId || globalThis.process?.env?.RAZORPAY_KEY_ID;
  const keySecret = ctx?.razorpayKeySecret || globalThis.process?.env?.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) {
    throw new Error('Razorpay credentials not configured — set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET');
  }
  const key = `${keyId}:${keySecret}`;
  if (!instances.has(key)) {
    instances.set(key, new Razorpay({ key_id: keyId, key_secret: keySecret }));
  }
  return instances.get(key);
}

export const razorpayTool = {
  schema: {
    type: 'function',
    function: {
      name: 'razorpay_payment',
      description: 'Razorpay (India) payment operations: create_order, fetch_order, fetch_payment, verify_signature.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'Razorpay action: create_order | fetch_order | fetch_payment | verify_signature' },
          amount: { type: 'number', description: 'Amount in paise (INR x 100) for create_order' },
          currency: { type: 'string', description: 'Currency code (default INR)', default: 'INR' },
          receipt: { type: 'string', description: 'Merchant receipt ID for create_order' },
          orderId: { type: 'string', description: 'Razorpay order ID (fetch_order/verify_signature)' },
          paymentId: { type: 'string', description: 'Razorpay payment ID (fetch_payment/verify_signature)' },
          razorpaySignature: { type: 'string', description: 'Razorpay signature (verify_signature)' },
          notes: { type: 'object', description: 'Arbitrary metadata notes', default: {} },
        },
        required: ['action'],
      },
    },
  },
  execute: async ({ action, amount, currency = 'INR', receipt, orderId, paymentId, razorpaySignature, notes = {} }, ctx) => {
    const rzp = getInstance(ctx);
    switch (action) {
      case 'create_order': {
        if (!amount) throw new Error('amount required for create_order');
        const order = await rzp.orders.create({ amount, currency, receipt, notes });
        return { success: true, id: order.id, amount: order.amount, currency: order.currency, status: order.status };
      }
      case 'fetch_order': {
        if (!orderId) throw new Error('orderId required for fetch_order');
        const order = await rzp.orders.fetch(orderId);
        return { success: true, id: order.id, amount: order.amount, currency: order.currency, status: order.status };
      }
      case 'fetch_payment': {
        if (!paymentId) throw new Error('paymentId required for fetch_payment');
        const payment = await rzp.payments.fetch(paymentId);
        return { success: true, id: payment.id, amount: payment.amount, currency: payment.currency, status: payment.status };
      }
      case 'verify_signature': {
        if (!orderId || !paymentId || !razorpaySignature) throw new Error('orderId, paymentId, razorpaySignature required');
        const body = orderId + '|' + paymentId;
        const expected = crypto.createHmac('sha256', globalThis.process?.env?.RAZORPAY_KEY_SECRET).update(body).digest('hex');
        return { success: true, valid: expected === razorpaySignature };
      }
      default:
        throw new Error(`Unknown Razorpay action: ${action}`);
    }
  },
};
