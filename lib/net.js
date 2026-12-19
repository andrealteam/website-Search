// Outbound HTTP helpers.
export const USER_AGENT = 'BusinessFinder/1.0 (self-hosted business search tool)';

// An error whose message is safe and useful to show to the person using the app.
export class UserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export async function getJson(url, { timeout = 15000 } = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res.json();
}
