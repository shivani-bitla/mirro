/**
 * Where the backend lives when the web client is hosted somewhere else (Vercel).
 * One setting drives both halves: vercel.mjs forwards /api there, and the client
 * opens its WebSocket there. Null means the api serves the client itself.
 */
export function backendOrigin(env = process.env) {
  const value = env.MIRRO_BACKEND_URL?.trim();
  if (!value) return null;
  try {
    return new URL(/^https?:\/\//.test(value) ? value : `https://${value}`).origin;
  } catch {
    throw new Error(`MIRRO_BACKEND_URL is not a valid address: "${value}"`);
  }
}
