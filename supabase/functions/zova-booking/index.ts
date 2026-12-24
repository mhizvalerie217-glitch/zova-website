const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json'
};

function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers });
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return reply(405, { error: 'Method not allowed.' });

  const secret = Deno.env.get('TURNSTILE_SECRET_KEY');
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!secret || !url || !serviceKey) {
    console.error('Booking service configuration is incomplete.');
    return reply(503, { error: 'Booking service is unavailable.' });
  }

  const length = Number(request.headers.get('content-length') || 0);
  if (length > 16000) return reply(413, { error: 'Request is too large.' });
  let input: { token?: unknown; booking?: unknown };
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).length > 16000) return reply(413, { error: 'Request is too large.' });
    input = JSON.parse(text);
  } catch {
    return reply(400, { error: 'Invalid request.' });
  }
  if (!input || typeof input.token !== 'string' || input.token.length > 2048 ||
      !input.booking || typeof input.booking !== 'object' || Array.isArray(input.booking)) {
    return reply(400, { error: 'Invalid booking or verification.' });
  }

  try {
    const verification = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret, response: input.token })
    });
    const result = await verification.json();
    if (!verification.ok || !result.success ||
        !['thezovaedits.vercel.app', 'thezovaedits-2cxv8kpxs-zovaeidts.vercel.app'].includes(result.hostname)) {
      return reply(403, { error: 'Verification failed. Please try again.' });
    }

    const saved = await fetch(`${url}/rest/v1/rpc/create_zova_booking`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`
      },
      body: JSON.stringify({ p_booking: input.booking })
    });
    if (!saved.ok) {
      console.error('Booking save failed:', saved.status, await saved.text());
      return reply(400, { error: 'Could not save booking. Check your details and try again.' });
    }
    const id = await saved.json();
    return reply(200, { id });
  } catch (error) {
    console.error('Booking service request failed:', error);
    return reply(503, { error: 'Booking service is unavailable. Please try again.' });
  }
});
