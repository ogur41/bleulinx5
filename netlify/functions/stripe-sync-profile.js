const { getDb, emailToKey } = require('./_lib/firebase');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return {
      statusCode: 405,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Method not allowed' }),
    };
  }

  try {
    const payload = JSON.parse(event.body || '{}');
    const uid = String(payload.uid || '').trim();
    const email = String(payload.email || '').trim().toLowerCase();

    if (!uid || !email || !email.includes('@')) {
      return {
        statusCode: 400,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'uid and valid email are required' }),
      };
    }

    const now = new Date().toISOString();
    const db = getDb();
    const emailKey = emailToKey(email);

    await db.ref(`stripeEmailIndex/${emailKey}`).update({
      uid,
      email,
      updatedAt: now,
    });

    await db.ref(`users/${uid}/profile`).update({
      email,
      updatedAt: now,
    });

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ok: true }),
    };
  } catch (error) {
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: error.message }),
    };
  }
};