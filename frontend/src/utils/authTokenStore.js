import axios from "axios";
import { BASE_URL } from "../config/api";

const AUTH_CHANNEL_NAME = "chat_auth_sync_v1";
const STORAGE_SYNC_KEY = "chat_auth_sync_event";
const LOCK_NAME = "chat_app_refresh_lock";
const REFRESH_SKEW_MS = 15 * 1000;

let accessToken = null;
let accessTokenExpiresAt = 0;
let inFlightSessionPromise = null;

const tokenListeners = new Set();
const logoutListeners = new Set();
const authSyncedListeners = new Set();

const parseJwtExpiryMs = (token) => {
  try {
    const parts = String(token || "").split(".");
    if (parts.length < 2) return 0;
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded));
    return typeof payload?.exp === "number" ? payload.exp * 1000 : 0;
  } catch {
    return 0;
  }
};

export const getAccessToken = () => accessToken;

export const isAccessTokenExpiredOrExpiring = () => {
  if (!accessToken) return true;
  if (!accessTokenExpiresAt) return false;
  return Date.now() >= accessTokenExpiresAt - REFRESH_SKEW_MS;
};

export const isExplicitAuthRejection = (error) => {
  const status = error?.response?.status;
  return status === 401 || status === 403 || Boolean(error?.isAuthRejected);
};

export const getStoredChatUser = () => {
  try {
    const raw = typeof window !== "undefined" ? localStorage.getItem("chat-user") : null;
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

export const hasStoredNonDemoUser = () => {
  const user = getStoredChatUser();
  return Boolean(user?._id && user._id !== "demo-user-me");
};

const notifyTokenListeners = () => {
  for (const cb of tokenListeners) {
    try {
      cb(accessToken);
    } catch {}
  }
};

export const onAccessTokenChange = (cb) => {
  tokenListeners.add(cb);
  return () => tokenListeners.delete(cb);
};

export const onCrossTabLogout = (cb) => {
  logoutListeners.add(cb);
  return () => logoutListeners.delete(cb);
};

export const onCrossTabAuthSync = (cb) => {
  authSyncedListeners.add(cb);
  return () => authSyncedListeners.delete(cb);
};

let channel = null;
if (typeof window !== "undefined" && typeof BroadcastChannel !== "undefined") {
  try {
    channel = new BroadcastChannel(AUTH_CHANNEL_NAME);
    channel.onmessage = (event) => {
      const data = event?.data;
      if (!data || typeof data !== "object") return;
      if (data.type === "TOKEN_REFRESHED" && typeof data.token === "string" && data.token) {
        accessToken = data.token;
        accessTokenExpiresAt = data.expiresAt || parseJwtExpiryMs(data.token);
        notifyTokenListeners();
        for (const cb of authSyncedListeners) {
          try {
            cb(data.user || null);
          } catch {}
        }
      } else if (data.type === "LOGOUT") {
        accessToken = null;
        accessTokenExpiresAt = 0;
        notifyTokenListeners();
        for (const cb of logoutListeners) {
          try {
            cb();
          } catch {}
        }
      }
    };
  } catch {
    channel = null;
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== STORAGE_SYNC_KEY || !e.newValue) return;
    try {
      const payload = JSON.parse(e.newValue);
      if (payload?.type === "LOGOUT") {
        accessToken = null;
        accessTokenExpiresAt = 0;
        notifyTokenListeners();
        for (const cb of logoutListeners) {
          try {
            cb();
          } catch {}
        }
      }
    } catch {}
  });
}

export const setAccessToken = (token, { broadcastUser = null, broadcast = false } = {}) => {
  const safeToken = typeof token === "string" && token.trim() ? token.trim() : null;
  accessToken = safeToken;
  accessTokenExpiresAt = safeToken ? parseJwtExpiryMs(safeToken) : 0;
  notifyTokenListeners();

  if (broadcast && safeToken && channel) {
    try {
      channel.postMessage({
        type: "TOKEN_REFRESHED",
        token: safeToken,
        expiresAt: accessTokenExpiresAt,
        user: broadcastUser,
      });
    } catch {}
  }
};

export const clearAccessToken = ({ broadcast = false } = {}) => {
  accessToken = null;
  accessTokenExpiresAt = 0;
  notifyTokenListeners();

  if (broadcast) {
    try {
      localStorage.removeItem("token");
      localStorage.removeItem("chat-user");
    } catch {}
    if (channel) {
      try {
        channel.postMessage({ type: "LOGOUT", ts: Date.now() });
      } catch {}
    }
    try {
      localStorage.setItem(
        STORAGE_SYNC_KEY,
        JSON.stringify({ type: "LOGOUT", ts: Date.now() })
      );
      localStorage.removeItem(STORAGE_SYNC_KEY);
    } catch {}
  }
};

const withRefreshLock = async (fn) => {
  if (typeof navigator !== "undefined" && navigator?.locks?.request) {
    return navigator.locks.request(LOCK_NAME, fn);
  }
  return fn();
};

const executeSingleRefresh = async ({ force = false } = {}) => {
  if (inFlightSessionPromise) {
    return inFlightSessionPromise;
  }

  inFlightSessionPromise = withRefreshLock(async () => {
    // Allow queued BroadcastChannel messages from a previous lock-holder tab to settle first
    if (!force && channel) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    if (!force && accessToken && !isAccessTokenExpiredOrExpiring()) {
      return { accessToken, user: getStoredChatUser() };
    }

    try {
      const res = await axios.post(
        `${BASE_URL}/api/v1/user/refresh`,
        {},
        {
          withCredentials: true,
          headers: {
            "X-Requested-With": "XMLHttpRequest",
          },
          _skipAuthInterceptor: true,
        }
      );

      const newToken = res?.data?.accessToken;
      if (typeof newToken !== "string" || !newToken.trim()) {
        const invalidErr = new Error("Refresh response did not include accessToken");
        invalidErr.isAuthRejected = true;
        throw invalidErr;
      }

      const resolvedUser = res?.data?.user || getStoredChatUser();
      setAccessToken(newToken, {
        broadcastUser: resolvedUser,
        broadcast: true,
      });
      return {
        accessToken: newToken,
        user: resolvedUser,
      };
    } catch (err) {
      if (isExplicitAuthRejection(err)) {
        err.isAuthRejected = true;
      } else {
        err.isTransientError = true;
      }
      throw err;
    }
  }).finally(() => {
    inFlightSessionPromise = null;
  });

  return inFlightSessionPromise;
};

/**
 * Always resolves to a string access token (never an object) or null, or rejects on error.
 */
export const refreshAccessToken = async ({ force = false } = {}) => {
  const result = await executeSingleRefresh({ force });
  return typeof result?.accessToken === "string" ? result.accessToken : null;
};

/**
 * Restores an existing non-demo session on boot. Resolves to { accessToken, user } or null.
 */
export const restoreSession = async () => {
  if (accessToken && !isAccessTokenExpiredOrExpiring()) {
    return { accessToken, user: getStoredChatUser() };
  }
  if (!hasStoredNonDemoUser()) {
    return null;
  }
  return executeSingleRefresh({ force: false });
};
