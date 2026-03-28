const Stripe = require('stripe');
const { getDb, emailToKey } = require('./_lib/firebase');

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
  apiVersion: '2026-02-25.clover',
});

function json(statusCode, payload) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  };
}

function roleFromSubscriptionStatus(status) {
  if (status === 'active') return 'pro';
  if (status === 'trialing') return 'trial';
  return 'expired';
}

function toRawBody(event) {
  if (event.isBase64Encoded) {
    return Buffer.from(event.body || '', 'base64').toString('utf8');
  }
  return event.body || '';
}

async function getUidByIndexes(db, { customerId, subscriptionId, email }) {
  if (subscriptionId) {
    const bySub = await db.ref(`stripeSubscriptions/${subscriptionId}`).once('value');
    if (bySub.exists()) return bySub.val();
  }

  if (customerId) {
    const byCustomer = await db.ref(`stripeCustomers/${customerId}`).once('value');
    if (byCustomer.exists()) return byCustomer.val();
  }

  if (email) {
    const byEmail = await db.ref(`stripeEmailIndex/${emailToKey(email)}`).once('value');
    if (byEmail.exists()) return byEmail.val().uid || null;
  }

  return null;
}

async function upsertSubscriptionState(db, uid, state) {
  const now = new Date().toISOString();

  const patch = {
    updatedAt: now,
    role: state.role,
    subscriptionStatus: state.subscriptionStatus,
  };

  if (Object.prototype.hasOwnProperty.call(state, 'stripeCustomerId')) {
    patch.stripeCustomerId = state.stripeCustomerId;
  }
  if (Object.prototype.hasOwnProperty.call(state, 'stripeSubscriptionId')) {
    patch.stripeSubscriptionId = state.stripeSubscriptionId;
  }
  if (Object.prototype.hasOwnProperty.call(state, 'trialEndsAt')) {
    patch.trialEndsAt = state.trialEndsAt;
  }

  await db.ref(`users/${uid}/profile`).update(patch);

  if (state.stripeCustomerId) {
    await db.ref(`stripeCustomers/${state.stripeCustomerId}`).set(uid);
  }
  if (state.stripeSubscriptionId) {
    await db.ref(`stripeSubscriptions/${state.stripeSubscriptionId}`).set(uid);
  }
}

async function markProcessed(db, eventId) {
  await db.ref(`stripeWebhookEvents/${eventId}`).set({ processedAt: new Date().toISOString() });
}

async function isAlreadyProcessed(db, eventId) {
  const snap = await db.ref(`stripeWebhookEvents/${eventId}`).once('value');
  return snap.exists();
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Method not allowed' });
  }

  const signature = event.headers['stripe-signature'] || event.headers['Stripe-Signature'];
  if (!signature) {
    return json(400, { error: 'Missing Stripe signature' });
  }

  let stripeEvent;
  try {
    stripeEvent = stripe.webhooks.constructEvent(
      toRawBody(event),
      signature,
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (error) {
    return json(400, { error: `Webhook signature verification failed: ${error.message}` });
  }

  const db = getDb();
  if (await isAlreadyProcessed(db, stripeEvent.id)) {
    return json(200, { ok: true, duplicate: true });
  }

  try {
    switch (stripeEvent.type) {
      case 'checkout.session.completed': {
        const session = stripeEvent.data.object;
        const customerId = session.customer || null;
        const subscriptionId = session.subscription || null;
        const email = (session.customer_details && session.customer_details.email)
          || session.customer_email
          || null;

        const uid = await getUidByIndexes(db, { customerId, subscriptionId, email });

        if (uid) {
          let subscriptionStatus = 'active';
          let trialEndsAt = null;
          if (subscriptionId) {
            const subscription = await stripe.subscriptions.retrieve(subscriptionId);
            subscriptionStatus = subscription.status;
            if (subscription.trial_end) {
              trialEndsAt = new Date(subscription.trial_end * 1000).toISOString();
            }
          }

          await upsertSubscriptionState(db, uid, {
            role: roleFromSubscriptionStatus(subscriptionStatus),
            subscriptionStatus,
            trialEndsAt,
            stripeCustomerId: customerId,
            stripeSubscriptionId: subscriptionId,
          });
        } else {
          await db.ref(`stripeOrphans/${session.id}`).set({
            type: stripeEvent.type,
            customerId,
            subscriptionId,
            email,
            receivedAt: new Date().toISOString(),
          });
        }
        break;
      }

      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        const subscription = stripeEvent.data.object;
        const customerId = subscription.customer || null;
        const subscriptionId = subscription.id;
        const subscriptionStatus = subscription.status || 'canceled';
        const trialEndsAt = subscription.trial_end
          ? new Date(subscription.trial_end * 1000).toISOString()
          : null;

        const uid = await getUidByIndexes(db, { customerId, subscriptionId, email: null });
        if (uid) {
          await upsertSubscriptionState(db, uid, {
            role: roleFromSubscriptionStatus(subscriptionStatus),
            subscriptionStatus,
            trialEndsAt,
            stripeCustomerId: customerId,
            stripeSubscriptionId: subscriptionId,
          });
        }
        break;
      }

      case 'invoice.payment_failed': {
        const invoice = stripeEvent.data.object;
        const customerId = invoice.customer || null;
        const subscriptionId = invoice.subscription || null;

        const uid = await getUidByIndexes(db, { customerId, subscriptionId, email: null });
        if (uid) {
          await upsertSubscriptionState(db, uid, {
            role: 'expired',
            subscriptionStatus: 'unpaid',
            trialEndsAt: null,
            stripeCustomerId: customerId,
            stripeSubscriptionId: subscriptionId,
          });
        }
        break;
      }

      default:
        break;
    }

    await markProcessed(db, stripeEvent.id);
    return json(200, { ok: true });
  } catch (error) {
    return json(500, { error: error.message });
  }
};
