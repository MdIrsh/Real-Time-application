import crypto from "crypto";
import jwt from "jsonwebtoken";
import { isOriginAllowed } from "../config/cors.js";

export const ACCESS_TOKEN_TTL = process.env.ACCESS_TOKEN_TTL || "15m";
export const REFRESH_TOKEN_TTL = process.env.REFRESH_TOKEN_TTL || "30d";
export const REFRESH_TOKEN_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const ROTATION_GRACE_WINDOW_MS = 15 * 1000;
export const MAX_SESSIONS_PER_USER = 10;
export const REFRESH_COOKIE_NAME = "refreshToken";
export const REFRESH_COOKIE_PATH = "/api/v1/user";

export const hashRefreshToken = (token) =>
  crypto.createHash("sha256").update(String(token || "")).digest("hex");

export const timingSafeHashEqual = (a, b) => {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) {
    return false;
  }
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
};

export const setNoStoreHeaders = (res) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
};

export const generateOpaqueId = () => crypto.randomUUID();

export const signAccessToken = ({ userId, tokenVersion = 0, sessionId }) => {
  const secret = process.env.JWT_SECRET_KEY;
  if (!secret) {
    throw new Error("JWT_SECRET_KEY is not configured");
  }
  return jwt.sign(
    {
      userId: String(userId),
      tv: Number(tokenVersion),
      sid: String(sessionId),
      typ: "access",
      jti: generateOpaqueId(),
    },
    secret,
    { expiresIn: ACCESS_TOKEN_TTL }
  );
};

export const signRefreshToken = ({ userId, tokenVersion = 0, sessionId, familyId }) => {
  const secret = process.env.JWT_SECRET_KEY;
  if (!secret) {
    throw new Error("JWT_SECRET_KEY is not configured");
  }
  return jwt.sign(
    {
      userId: String(userId),
      tv: Number(tokenVersion),
      sid: String(sessionId),
      fid: String(familyId),
      typ: "refresh",
      jti: generateOpaqueId(),
    },
    secret,
    { expiresIn: REFRESH_TOKEN_TTL }
  );
};

export const shouldUseSecureCookies = (req) => {
  const forwardedProto = String(req?.headers?.["x-forwarded-proto"] || "").toLowerCase();
  return Boolean(
    process.env.NODE_ENV === "production" ||
      req?.secure ||
      forwardedProto.split(",")[0]?.trim() === "https"
  );
};

export const getRefreshCookieOptions = (req) => ({
  maxAge: REFRESH_TOKEN_MAX_AGE_MS,
  httpOnly: true,
  sameSite: "lax",
  secure: shouldUseSecureCookies(req),
  path: REFRESH_COOKIE_PATH,
});

export const clearAuthCookies = (res, req) => {
  const secure = shouldUseSecureCookies(req);
  res.cookie(REFRESH_COOKIE_NAME, "", {
    maxAge: 0,
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: REFRESH_COOKIE_PATH,
  });
  // Clear legacy 365d cookie if present in existing browsers
  res.cookie("token", "", {
    maxAge: 0,
    httpOnly: true,
    sameSite: secure ? "none" : "lax",
    secure,
    path: "/",
  });
};

export const verifyCsrfForCookieAuth = (req) => {
  const origin = typeof req?.headers?.origin === "string" ? req.headers.origin.trim() : "";
  if (origin) {
    if (!isOriginAllowed(origin)) {
      return { ok: false, reason: "Origin not allowed" };
    }
  } else if (typeof req?.headers?.referer === "string" && req.headers.referer.trim()) {
    try {
      const refererOrigin = new URL(req.headers.referer.trim()).origin;
      if (!isOriginAllowed(refererOrigin)) {
        return { ok: false, reason: "Referer origin not allowed" };
      }
    } catch {
      return { ok: false, reason: "Invalid referer header" };
    }
  }

  const customHeader = req?.headers?.["x-requested-with"];
  if (typeof customHeader !== "string" || !customHeader.trim()) {
    return { ok: false, reason: "Missing X-Requested-With header" };
  }

  return { ok: true };
};

export const isSessionActiveOnUser = (user, decoded, { expectedType = "access" } = {}) => {
  if (!user || !decoded) {
    return { valid: false, reason: "Missing user or token claims" };
  }
  if (decoded.typ !== expectedType) {
    return { valid: false, reason: "Invalid token type" };
  }
  if (!decoded.userId || String(decoded.userId) !== String(user._id)) {
    return { valid: false, reason: "Token user mismatch" };
  }
  const userVersion = Number(user.tokenVersion ?? 0);
  if (typeof decoded.tv !== "number" || decoded.tv !== userVersion) {
    return { valid: false, reason: "Token version revoked" };
  }
  if (!decoded.sid) {
    return { valid: false, reason: "Missing session identifier" };
  }
  const now = Date.now();
  const sessions = Array.isArray(user.sessions) ? user.sessions : [];
  const activeSession = sessions.find(
    (s) =>
      String(s.sessionId) === String(decoded.sid) &&
      (!s.expiresAt || new Date(s.expiresAt).getTime() > now)
  );
  if (!activeSession) {
    return { valid: false, reason: "Session expired or revoked" };
  }
  return { valid: true, session: activeSession };
};

export const pruneAndCapUserSessions = (user, now = Date.now()) => {
  const active = (Array.isArray(user.sessions) ? user.sessions : []).filter(
    (s) => !s.expiresAt || new Date(s.expiresAt).getTime() > now
  );
  if (active.length >= MAX_SESSIONS_PER_USER) {
    active.sort(
      (a, b) =>
        new Date(a.lastUsedAt || a.createdAt || 0).getTime() -
        new Date(b.lastUsedAt || b.createdAt || 0).getTime()
    );
    const keepCount = MAX_SESSIONS_PER_USER - 1;
    user.sessions = keepCount > 0 ? active.slice(active.length - keepCount) : [];
  } else {
    user.sessions = active;
  }
};

export const buildDeviceHint = (req) => {
  const ua = typeof req?.headers?.["user-agent"] === "string" ? req.headers["user-agent"] : "";
  return ua.trim().slice(0, 120);
};
