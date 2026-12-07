const isVercelHost =
  typeof window !== "undefined" && window.location.hostname.endsWith(".vercel.app");

// Same-origin REST API base URL ("") routes through dev proxy / Vercel rewrite so
// HttpOnly refresh cookies are strictly first-party across Chrome, Firefox, and Safari.
// On .vercel.app, ignore stale REACT_APP_API_URL unless REACT_APP_FORCE_DIRECT_API === "true".
export const BASE_URL =
  process.env.REACT_APP_FORCE_DIRECT_API === "true" && process.env.REACT_APP_API_URL
    ? process.env.REACT_APP_API_URL
    : !isVercelHost && process.env.REACT_APP_API_URL
    ? process.env.REACT_APP_API_URL
    : "";

// Direct backend WebSocket origin (Vercel HTTP rewrites do not proxy persistent Socket.IO WebSockets)
export const SOCKET_URL =
  process.env.REACT_APP_SOCKET_URL ||
  process.env.REACT_APP_API_URL ||
  (typeof window !== "undefined" &&
  (window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1")
    ? "http://localhost:5000"
    : typeof window !== "undefined" &&
      (window.location.hostname.startsWith("192.168.") ||
        window.location.hostname.startsWith("10.") ||
        window.location.hostname.startsWith("172."))
    ? `http://${window.location.hostname}:5000`
    : typeof window !== "undefined" &&
      window.location.hostname.includes("loca.lt")
    ? "https://irshad-chat-api.loca.lt"
    : "https://real-time-application-35ha.onrender.com");



