const admin = require('firebase-admin');

let app;

function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function getPrivateKey() {
  return required('FIREBASE_PRIVATE_KEY').replace(/\\n/g, '\n');
}

function initAdmin() {
  if (app) return app;

  const projectId = required('FIREBASE_PROJECT_ID');
  const clientEmail = required('FIREBASE_CLIENT_EMAIL');
  const privateKey = getPrivateKey();
  const databaseURL = required('FIREBASE_DATABASE_URL');

  app = admin.initializeApp({
    credential: admin.credential.cert({
      projectId,
      clientEmail,
      privateKey,
    }),
    databaseURL,
  });

  return app;
}

function getDb() {
  const initialized = initAdmin();
  return admin.database(initialized);
}

function emailToKey(email) {
  return Buffer.from(String(email || '').trim().toLowerCase())
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

module.exports = {
  getDb,
  emailToKey,
};