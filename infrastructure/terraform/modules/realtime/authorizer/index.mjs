// AppSync Events authorizer for browser sockets. The app's API mints a token for the signed-in
// user: base64url({ sub, exp }) + "." + base64url(HMAC-SHA256("realtime:" + secret)). A socket
// may connect with a valid token and subscribe only to /users/<sub>. Browsers never publish:
// the API does, signed with its IAM role.
import { createHmac, timingSafeEqual } from "node:crypto";

const deny = { isAuthorized: false };

function verify(token) {
  const [payload = "", signature = ""] = token.split(".");
  const expected = createHmac("sha256", `realtime:${process.env.SIGNING_SECRET}`)
    .update(payload)
    .digest();
  const sent = Buffer.from(signature, "base64url");
  if (sent.length !== expected.length || !timingSafeEqual(sent, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (typeof claims.sub !== "string" || !(claims.exp > Date.now() / 1000)) return null;
    return claims;
  } catch {
    return null;
  }
}

export async function handler(event) {
  const claims = verify(event.authorizationToken ?? "");
  if (!claims) return deny;
  const { operation, channel } = event.requestContext ?? {};
  if (operation === "EVENT_CONNECT") return { isAuthorized: true, ttlOverride: 0 };
  if (operation === "EVENT_SUBSCRIBE" && channel === `/users/${claims.sub}`) {
    return { isAuthorized: true, ttlOverride: 0 };
  }
  return deny;
}
