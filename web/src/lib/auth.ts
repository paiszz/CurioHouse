export const SESSION_COOKIE_NAME = "curiohouse_session";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 hari

const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function toBase64Url(input: string): string {
  const bytes = encoder.encode(input);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(input: string): string | null {
  try {
    const padded = input.replace(/-/g, "+").replace(/_/g, "/") +
      "=".repeat((4 - (input.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

function constantTimeEqual(a: string, b: string): boolean {
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  if (aBytes.length !== bBytes.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

async function signHmac(data: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(data));
  return toHex(signature);
}

export async function hashPin(pin: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(pin.trim()));
  return toHex(digest);
}

export async function verifyPin(pin: string): Promise<boolean> {
  const expectedHash = process.env.CEO_PIN_HASH?.trim().toLowerCase();
  if (!expectedHash || expectedHash.length < 32) {
    return false;
  }
  const candidateHash = await hashPin(pin);
  return constantTimeEqual(candidateHash, expectedHash);
}

interface SessionPayload {
  role: "ceo";
  iat: number;
  exp: number;
}

export async function createSessionToken(): Promise<string | null> {
  const secret = process.env.CEO_SESSION_SECRET?.trim();
  if (!secret || secret.length < 16) {
    return null;
  }

  const now = Math.floor(Date.now() / 1000);
  const payload: SessionPayload = {
    role: "ceo",
    iat: now,
    exp: now + SESSION_TTL_SECONDS,
  };

  const encodedPayload = toBase64Url(JSON.stringify(payload));
  const signature = await signHmac(encodedPayload, secret);
  return `${encodedPayload}.${signature}`;
}

export async function verifySessionToken(
  token: string | undefined
): Promise<boolean> {
  if (!token) {
    return false;
  }
  const secret = process.env.CEO_SESSION_SECRET?.trim();
  if (!secret || secret.length < 16) {
    return false;
  }

  const parts = token.split(".");
  if (parts.length !== 2) {
    return false;
  }

  const [encodedPayload, providedSignature] = parts;
  if (!encodedPayload || !providedSignature) {
    return false;
  }

  const expectedSignature = await signHmac(encodedPayload, secret);
  if (!constantTimeEqual(providedSignature, expectedSignature)) {
    return false;
  }

  const decoded = fromBase64Url(encodedPayload);
  if (!decoded) {
    return false;
  }

  try {
    const parsed = JSON.parse(decoded) as Partial<SessionPayload>;
    const now = Math.floor(Date.now() / 1000);
    return parsed.role === "ceo" && typeof parsed.exp === "number" && parsed.exp > now;
  } catch {
    return false;
  }
}

export function getSessionCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  };
}
