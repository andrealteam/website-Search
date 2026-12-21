// One shared password, set as APP_PASSWORD. Signing in gives the browser a signed cookie, so nothing is stored per session.
import { createHmac, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { UserError } from './net.js';

const derive = promisify(scrypt);
const SESSION_DAYS = 30;
const MAX_FAILURES = 10; // per address in 15 minutes
const COOKIE = 'bf_session';
export const MIN_PASSWORD = 10;

export class Auth {
  // store needs countLogin(key) -> attempts so far, and clearLogins(key)
  constructor({ password, store, secure }) {
    Object.assign(this, { password, store, secure });
  }

  // The key comes from the password, so changing the password signs everybody out.
  // scrypt is slow on purpose: a stolen cookie cannot be used to guess the password quickly.
  async open() {
    this.key = this.password ? await derive(this.password, 'business-finder-session-v1', 32) : null;
  }

  get required() {
    return Boolean(this.key);
  }

  sign(expires) {
    return createHmac('sha256', this.key).update(String(expires)).digest('base64url');
  }

  signedIn(req) {
    if (!this.required) return true;
    const value = (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    const [expires, signature] = (value || '').split('.');
    if (!/^\d{13}$/.test(expires) || !signature || Number(expires) < Date.now()) return false;
    const [given, expected] = [Buffer.from(signature), Buffer.from(this.sign(expires))];
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  cookie(value, seconds) {
    return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${this.secure ? '; Secure' : ''}`;
  }

  async signIn(req, res, password) {
    if (!this.required) return;
    // Only a keyed hash of the address is stored. Vercel sets x-forwarded-for itself, so visitors cannot fake it there.
    const address = (this.secure && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket?.remoteAddress || '';
    const visitor = createHmac('sha256', this.key).update(`address:${address}`).digest('base64url');
    if (await this.store.countLogin(visitor) > MAX_FAILURES) throw new UserError('Too many attempts. Wait 15 minutes and try again.', 429);
    const given = typeof password === 'string' && password.length <= 200 ? await derive(password, 'business-finder-session-v1', 32) : Buffer.alloc(32);
    if (!timingSafeEqual(given, this.key)) throw new UserError('That password is not correct.', 403);
    await this.store.clearLogins(visitor);
    const expires = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
    res.setHeader('Set-Cookie', this.cookie(`${expires}.${this.sign(expires)}`, SESSION_DAYS * 24 * 60 * 60));
  }

  signOut(res) {
    res.setHeader('Set-Cookie', this.cookie('', 0));
  }
}
