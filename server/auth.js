import { betterAuth } from 'better-auth';
import { toNodeHandler, fromNodeHeaders } from 'better-auth/node';
import { pool, isFirstUserAdmin } from './store.js';

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const BETTER_AUTH_URL = process.env.BETTER_AUTH_URL || 'http://localhost:3001';
const BETTER_AUTH_SECRET =
  process.env.BETTER_AUTH_SECRET ||
  process.env.AUTH_SECRET ||
  'dev-secret-change-me-in-production-32chars-min';

const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

export const googleEnabled = Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET);

export const auth = pool
  ? betterAuth({
      database: pool,
      secret: BETTER_AUTH_SECRET,
      baseURL: BETTER_AUTH_URL,
      trustedOrigins: [
        'http://localhost:5173',
        'http://localhost:3001',
        BETTER_AUTH_URL,
      ],
      emailAndPassword: {
        enabled: true,
        minPasswordLength: 6,
      },
      socialProviders: googleEnabled
        ? {
            google: {
              clientId: GOOGLE_CLIENT_ID,
              clientSecret: GOOGLE_CLIENT_SECRET,
            },
          }
        : undefined,
    })
  : null;

export const authHandler = auth ? toNodeHandler(auth) : null;

export async function checkIsAdmin(email) {
  if (!email) return false;
  if (ADMIN_EMAILS.length > 0) {
    return ADMIN_EMAILS.includes(email.toLowerCase());
  }
  // If ADMIN_EMAILS is not configured, the very first registered user becomes admin
  return isFirstUserAdmin(email);
}

export async function getSessionUser(req) {
  if (!auth) {
    // Local fallback when DATABASE_URL isn't configured yet
    return null;
  }
  try {
    const session = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });
    if (!session?.user) return null;
    const isAdmin = await checkIsAdmin(session.user.email);
    return {
      id: session.user.id,
      name: session.user.name,
      email: session.user.email,
      image: session.user.image || null,
      isAdmin,
    };
  } catch {
    return null;
  }
}

export function getAuthCapabilities() {
  return {
    enabled: Boolean(auth),
    googleEnabled,
    adminEmailsConfigured: ADMIN_EMAILS.length > 0,
  };
}
