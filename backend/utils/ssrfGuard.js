import dns from "node:dns/promises";
import net from "node:net";

const APPROVED_EXACT_HOSTS = new Set([
  "jiotunepreview.jio.com",
  "c.saavncdn.com",
  "aac.saavncdn.com",
  "h.saavncdn.com",
]);

const APPROVED_HOST_SUFFIXES = [".saavncdn.com"];

const APPROVED_CONTENT_TYPES = [
  "audio/",
  "video/mp4",
  "application/octet-stream",
];

export const MAX_PROXY_AUDIO_BYTES = 15 * 1024 * 1024; // 15MB
export const PROXY_FETCH_TIMEOUT_MS = 15000;

export class SsrfBlockedError extends Error {
  constructor(message, statusCode = 403) {
    super(message);
    this.name = "SsrfBlockedError";
    this.statusCode = statusCode;
  }
}

const isPrivateIPv4 = (ip) => {
  const parts = ip.split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;

  // 0.0.0.0/8 (This network), 10.0.0.0/8 (Private), 100.64.0.0/10 (CGNAT)
  if (a === 0 || a === 10 || (a === 100 && b >= 64 && b <= 127)) return true;
  // 127.0.0.0/8 (Loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (Link-local & Cloud metadata 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (Private)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24, 192.0.2.0/24, 192.168.0.0/16
  if (a === 192 && (b === 168 || b === 0)) return true;
  // 198.18.0.0/15 (Benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 224.0.0.0/4+ (Multicast / Reserved / Broadcast)
  if (a >= 224) return true;

  return false;
};

export const isDisallowedIp = (ip) => {
  if (!ip) return true;
  const normalized = ip.toLowerCase().trim();

  if (net.isIPv4(normalized)) {
    return isPrivateIPv4(normalized);
  }

  if (net.isIPv6(normalized)) {
    // Strip zone index if present
    const clean = normalized.split("%")[0];
    if (clean === "::" || clean === "::1") return true;
    // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:169.254.169.254)
    if (clean.startsWith("::ffff:")) {
      const mapped = clean.slice(7);
      if (net.isIPv4(mapped)) return isPrivateIPv4(mapped);
    }
    // Unique local (fc00::/7) and link-local (fe80::/10) and multicast (ff00::/8)
    if (
      clean.startsWith("fc") ||
      clean.startsWith("fd") ||
      clean.startsWith("fe8") ||
      clean.startsWith("fe9") ||
      clean.startsWith("fea") ||
      clean.startsWith("feb") ||
      clean.startsWith("ff")
    ) {
      return true;
    }
    return false;
  }

  return true;
};

const isHostApproved = (hostname) => {
  const host = hostname.toLowerCase();
  if (APPROVED_EXACT_HOSTS.has(host)) return true;
  return APPROVED_HOST_SUFFIXES.some(
    (suffix) => host.length > suffix.length && host.endsWith(suffix)
  );
};

export const validateApprovedAudioUrl = async (
  rawUrl,
  { dnsLookup = (host) => dns.lookup(host, { all: true }) } = {}
) => {
  if (!rawUrl || typeof rawUrl !== "string") {
    throw new SsrfBlockedError("No audio URL provided", 400);
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new SsrfBlockedError("Invalid audio URL format", 400);
  }

  if (parsed.protocol !== "https:") {
    throw new SsrfBlockedError("Only HTTPS audio URLs are permitted", 403);
  }

  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError("URL credentials are not permitted", 403);
  }

  if (parsed.port && parsed.port !== "443") {
    throw new SsrfBlockedError("Non-standard ports are not permitted", 403);
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    net.isIP(hostname) !== 0
  ) {
    throw new SsrfBlockedError("Direct IP or internal hostnames are blocked", 403);
  }

  if (!isHostApproved(hostname)) {
    throw new SsrfBlockedError("Audio domain is not on the approved allowlist", 403);
  }

  let records;
  try {
    records = await dnsLookup(hostname);
  } catch {
    throw new SsrfBlockedError("Unable to resolve approved audio host", 502);
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new SsrfBlockedError("No DNS records resolved for audio host", 502);
  }

  for (const rec of records) {
    if (isDisallowedIp(rec.address)) {
      throw new SsrfBlockedError("Resolved IP address is blocked", 403);
    }
  }

  return parsed.toString();
};

export const fetchSafeAudioStream = async (
  rawUrl,
  { fetchImpl = fetch, dnsLookup } = {}
) => {
  const safeUrl = await validateApprovedAudioUrl(rawUrl, { dnsLookup });

  const response = await fetchImpl(safeUrl, {
    method: "GET",
    redirect: "error",
    signal: AbortSignal.timeout(PROXY_FETCH_TIMEOUT_MS),
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    },
  });

  if (!response.ok) {
    throw new SsrfBlockedError("Failed to fetch approved audio stream", response.status);
  }

  const contentType = (response.headers.get("content-type") || "audio/mpeg").toLowerCase();
  const isAllowedType = APPROVED_CONTENT_TYPES.some((prefix) =>
    contentType.startsWith(prefix)
  );
  if (!isAllowedType) {
    throw new SsrfBlockedError("Upstream resource is not a valid audio stream", 415);
  }

  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader && Number(contentLengthHeader) > MAX_PROXY_AUDIO_BYTES) {
    throw new SsrfBlockedError("Audio stream exceeds maximum allowed size", 413);
  }

  const chunks = [];
  let totalBytes = 0;

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_PROXY_AUDIO_BYTES) {
        try {
          await reader.cancel();
        } catch {}
        throw new SsrfBlockedError("Audio stream exceeds maximum allowed size", 413);
      }
      chunks.push(Buffer.from(value));
    }
  } else {
    const arrayBuffer = await response.arrayBuffer();
    totalBytes = arrayBuffer.byteLength;
    if (totalBytes > MAX_PROXY_AUDIO_BYTES) {
      throw new SsrfBlockedError("Audio stream exceeds maximum allowed size", 413);
    }
    chunks.push(Buffer.from(arrayBuffer));
  }

  return {
    buffer: Buffer.concat(chunks),
    contentType: response.headers.get("content-type") || "audio/mpeg",
    contentLength: totalBytes,
  };
};
