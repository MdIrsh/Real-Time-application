const DEFAULT_ALLOWED_ORIGINS = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "https://real-time-application-cyan.vercel.app",
];

export const getAllowedOrigins = () => {
  const extraOrigins = (process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  return Array.from(
    new Set(
      [...DEFAULT_ALLOWED_ORIGINS, process.env.FRONTEND_URL, ...extraOrigins].filter(
        Boolean
      )
    )
  );
};

export const isOriginAllowed = (origin) => {
  // Non-browser clients (UptimeRobot, curl, server health checks) omit Origin
  if (!origin) return true;

  const allowedOrigins = getAllowedOrigins();
  if (allowedOrigins.includes(origin)) {
    return true;
  }

  // Strictly scope Vercel preview deployments to this application's subdomain prefix only
  if (/^https:\/\/real-time-application(?:-[a-z0-9-]+)?\.vercel\.app$/i.test(origin)) {
    return true;
  }

  // Allow RFC1918 LAN dev origins on CRA port 3000 strictly outside production (HOST=0.0.0.0 mobile testing)
  if (
    process.env.NODE_ENV !== "production" &&
    /^http:\/\/(192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}):3000$/.test(
      origin
    )
  ) {
    return true;
  }

  return false;
};

export class CorsNotAllowedError extends Error {
  constructor(origin) {
    super(`CORS policy: Origin not allowed (${origin || "unknown"})`);
    this.name = "CorsNotAllowedError";
    this.statusCode = 403;
  }
}

export const corsOptions = {
  origin: (origin, callback) => {
    if (isOriginAllowed(origin)) {
      return callback(null, true);
    }
    return callback(new CorsNotAllowedError(origin), false);
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "x-access-token",
    "token",
    "X-Requested-With",
  ],
  maxAge: 600,
};
