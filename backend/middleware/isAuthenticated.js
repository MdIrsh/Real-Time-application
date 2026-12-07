import jwt from "jsonwebtoken";
import { User } from "../models/userModel.js";
import { isSessionActiveOnUser } from "../utils/authTokens.js";

const isAuthenticated = async (req, res, next) => {
  try {
    // 1. Check Authorization header: Bearer <token>
    const authHeader = req.headers.authorization || req.headers.Authorization;
    let bearerToken = null;
    if (authHeader && typeof authHeader === "string") {
      if (authHeader.startsWith("Bearer ")) {
        bearerToken = authHeader.split(" ")[1];
      } else {
        bearerToken = authHeader;
      }
    }

    // 2. Fallback to legacy non-cookie headers (never accept refresh cookie as access token)
    const token =
      bearerToken ||
      req.headers["x-access-token"] ||
      req.headers["token"];

    if (!token) {
      return res.status(401).json({
        message: "User not authenticated .",
      });
    }

    const decode = jwt.verify(token, process.env.JWT_SECRET_KEY);
    if (!decode || !decode.userId) {
      return res.status(401).json({
        message: "Invalid token",
      });
    }

    const user = await User.findById(decode.userId)
      .select("tokenVersion sessions")
      .lean();
    const sessionCheck = isSessionActiveOnUser(user, decode, {
      expectedType: "access",
    });
    if (!sessionCheck.valid) {
      return res.status(401).json({
        message: sessionCheck.reason || "Session expired or revoked",
      });
    }

    req.id = String(decode.userId);
    req.sessionId = String(decode.sid);
    req.tokenVersion = Number(decode.tv);
    next();
  } catch (error) {
    console.log("Authentication error:", error?.message || error);
    return res.status(401).json({
      message: "User not authenticated .",
    });
  }
};

export default isAuthenticated;