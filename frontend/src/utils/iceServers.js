import axios from "axios";
import { BASE_URL } from "../config/api";

export const DEFAULT_STUN_CONFIG = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun2.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" },
  ],
  iceCandidatePoolSize: 10,
};

let cachedIceConfig = null;
let cachedAt = 0;
const CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * Fetches ICE (STUN + env-configured TURN) configuration from the authenticated backend.
 * Zero TURN credentials are embedded in frontend source code.
 */
export const getIceServers = async ({ forceRefresh = false } = {}) => {
  if (!forceRefresh && cachedIceConfig && Date.now() - cachedAt < CACHE_TTL_MS) {
    return cachedIceConfig;
  }

  try {
    const res = await axios.get(`${BASE_URL}/api/v1/user/ice-servers`, {
      withCredentials: true,
      timeout: 4000,
    });
    if (Array.isArray(res.data?.iceServers) && res.data.iceServers.length > 0) {
      cachedIceConfig = {
        iceServers: res.data.iceServers,
        iceCandidatePoolSize: Number(res.data.iceCandidatePoolSize) || 10,
      };
      cachedAt = Date.now();
      return cachedIceConfig;
    }
  } catch {
    // Graceful STUN fallback if offline/demo/unreachable
  }

  return DEFAULT_STUN_CONFIG;
};

export const clearIceServersCache = () => {
  cachedIceConfig = null;
  cachedAt = 0;
};
