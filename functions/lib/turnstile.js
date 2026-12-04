/**
 * Shared Cloudflare Turnstile verification (fail closed when secret is absent).
 */

export async function verifyTurnstile(env, token) {
  const secret = env && env.TURNSTILE_SECRET_KEY;
  if (!secret || !String(secret).trim()) {
    return {
      ok: false,
      status: 503,
      code: 'turnstile_not_configured',
      error: 'turnstile_not_configured',
    };
  }
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!cleanToken) {
    return {
      ok: false,
      status: 400,
      code: 'missing_turnstile',
      error: 'turnstile verification required',
    };
  }
  try {
    const resp = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `secret=${encodeURIComponent(secret)}&response=${encodeURIComponent(cleanToken)}`,
    });
    const result = await resp.json();
    if (!result || !result.success) {
      return {
        ok: false,
        status: 403,
        code: 'turnstile_failed',
        error: 'turnstile verification failed',
      };
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      status: 502,
      code: 'turnstile_error',
      error: 'turnstile_request_failed',
    };
  }
}
