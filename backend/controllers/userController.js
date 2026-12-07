import crypto from "crypto";
import mongoose from "mongoose";
import { User } from "../models/userModel.js";
import { FriendRequest } from "../models/friendRequestModel.js";
import {
  getReceiverSocketId,
  io,
  disconnectUserSessionSockets,
  disconnectAllUserSockets,
  invalidateRelatedPeersCache,
} from "../socket/socket.js";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { escapeRegex } from "../middleware/validateRequest.js";
import {
  MAX_SESSIONS_PER_USER,
  REFRESH_COOKIE_NAME,
  REFRESH_TOKEN_MAX_AGE_MS,
  ROTATION_GRACE_WINDOW_MS,
  buildDeviceHint,
  clearAuthCookies,
  generateOpaqueId,
  getRefreshCookieOptions,
  hashRefreshToken,
  setNoStoreHeaders,
  shouldUseSecureCookies,
  signAccessToken,
  signRefreshToken,
  verifyCsrfForCookieAuth,
} from "../utils/authTokens.js";

const sanitizeUser = (u) => {
  if (!u) return null;
  const userObj = u.toObject ? u.toObject() : { ...u };
  let photo = userObj.profilePhoto;
  if (!photo || photo.includes("avatar.iran.liara.run")) {
    const seed = encodeURIComponent(userObj.username || userObj.fullName || "User");
    photo =
      userObj.gender === "female"
        ? `https://api.dicebear.com/10.x/lorelei/svg?seed=${seed}`
        : `https://api.dicebear.com/10.x/personas/svg?seed=${seed}`;
  }
  userObj.profilePhoto = photo;
  userObj.userStatus = userObj.userStatus || "Online";
  delete userObj.password;
  delete userObj.sessions;
  delete userObj.tokenVersion;
  return userObj;
};

export const register = async (req, res) => {
  try {
    const { fullName, username, password, confirmPassword, gender, profilePhoto } = req.body;

    if (!fullName || !username || !password || !confirmPassword || !gender) {
      return res.status(400).json({ message: "All fields are required" });
    }
    if (password !== confirmPassword) {
      return res.status(400).json({ message: "Passwords do not match" });
    }
    const user = await User.findOne({ username });
    if (user) {
      return res
        .status(400)
        .json({ message: "Username already exists, please try another" });
    }
    const hashedPassword = await bcrypt.hash(password, 10);

    const maleProfilePhoto = `https://api.dicebear.com/10.x/personas/svg?seed=${encodeURIComponent(
      username
    )}`;
    const femaleProfilePhoto = `https://api.dicebear.com/10.x/lorelei/svg?seed=${encodeURIComponent(
      username
    )}`;

    const finalPhoto =
      profilePhoto && profilePhoto.trim()
        ? profilePhoto
        : gender === "female"
        ? femaleProfilePhoto
        : maleProfilePhoto;

    await User.create({
      fullName,
      username,
      password: hashedPassword,
      profilePhoto: finalPhoto,
      gender,
      friends: [],
    });

    return res.status(201).json({
      message: "Account created successfully.",
      success: true,
    });
  } catch (error) {
    console.log("Register error:", error);
    return res.status(500).json({
      message: error?.message || "Registration failed. Please try again.",
      success: false,
    });
  }
};

export const login = async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ message: "All fields are required" });
    }
    const user = await User.findOne({ username });
    if (!user) {
      return res.status(400).json({
        message: "Incorrect username or password",
        success: false,
      });
    }
    const isPasswordMatch = await bcrypt.compare(password, user.password);
    if (!isPasswordMatch) {
      return res.status(400).json({
        message: "Incorrect username or password",
        success: false,
      });
    }
    const sessionId = generateOpaqueId();
    const familyId = generateOpaqueId();
    const tokenVersion = Number(user.tokenVersion ?? 0);

    const accessToken = signAccessToken({
      userId: user._id,
      tokenVersion,
      sessionId,
    });
    const refreshToken = signRefreshToken({
      userId: user._id,
      tokenVersion,
      sessionId,
      familyId,
    });

    const now = new Date();
    const newSession = {
      sessionId,
      familyId,
      tokenHash: hashRefreshToken(refreshToken),
      graceValidHashes: [],
      prevTokenHash: null,
      prevRotatedAt: null,
      deviceHint: buildDeviceHint(req),
      createdAt: now,
      lastUsedAt: now,
      expiresAt: new Date(now.getTime() + REFRESH_TOKEN_MAX_AGE_MS),
    };

    await User.updateOne(
      { _id: user._id },
      { $pull: { sessions: { expiresAt: { $lte: now } } } }
    );
    await User.updateOne(
      { _id: user._id },
      {
        $push: {
          sessions: {
            $each: [newSession],
            $sort: { lastUsedAt: 1 },
            $slice: -MAX_SESSIONS_PER_USER,
          },
        },
      }
    );

    const sanitized = sanitizeUser(user);
    const secure = shouldUseSecureCookies(req);
    setNoStoreHeaders(res);
    return res
      .status(200)
      .cookie(REFRESH_COOKIE_NAME, refreshToken, getRefreshCookieOptions(req))
      .cookie("token", "", {
        maxAge: 0,
        httpOnly: true,
        sameSite: secure ? "none" : "lax",
        secure,
        path: "/",
      })
      .json({
        _id: sanitized._id,
        username: sanitized.username,
        fullName: sanitized.fullName,
        profilePhoto: sanitized.profilePhoto,
        gender: sanitized.gender,
        userStatus: sanitized.userStatus,
        accessToken,
      });
  } catch (error) {
    console.log("Login error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const refreshAccessToken = async (req, res) => {
  try {
    setNoStoreHeaders(res);
    const csrf = verifyCsrfForCookieAuth(req);
    if (!csrf.ok) {
      return res.status(403).json({
        message: `CSRF check failed: ${csrf.reason}`,
        success: false,
      });
    }

    const rawRefreshToken = req.cookies?.[REFRESH_COOKIE_NAME];
    if (!rawRefreshToken) {
      return res.status(401).json({
        message: "Missing refresh token",
        success: false,
      });
    }

    let decoded;
    try {
      decoded = jwt.verify(rawRefreshToken, process.env.JWT_SECRET_KEY);
    } catch {
      clearAuthCookies(res, req);
      return res.status(401).json({
        message: "Invalid or expired refresh token",
        success: false,
      });
    }

    if (
      !decoded ||
      decoded.typ !== "refresh" ||
      typeof decoded.tv !== "number" ||
      !decoded.userId ||
      !decoded.sid ||
      !decoded.fid
    ) {
      clearAuthCookies(res, req);
      return res.status(401).json({
        message: "Malformed refresh token",
        success: false,
      });
    }

    const now = new Date();
    const nowMs = now.getTime();
    const incomingHash = hashRefreshToken(rawRefreshToken);
    const nextRefreshToken = signRefreshToken({
      userId: decoded.userId,
      tokenVersion: decoded.tv,
      sessionId: String(decoded.sid),
      familyId: String(decoded.fid),
    });
    const nextHash = hashRefreshToken(nextRefreshToken);
    const nextExpiresAt = new Date(nowMs + REFRESH_TOKEN_MAX_AGE_MS);

    // Atomic single-winner CAS rotation: matches current tokenHash OR any valid replacement
    // token minted during the previous grace window; clears graceValidHashes on advance.
    const rotatedUser = await User.findOneAndUpdate(
      {
        _id: decoded.userId,
        tokenVersion: decoded.tv,
        sessions: {
          $elemMatch: {
            sessionId: String(decoded.sid),
            familyId: String(decoded.fid),
            expiresAt: { $gt: now },
            $or: [{ tokenHash: incomingHash }, { graceValidHashes: incomingHash }],
          },
        },
      },
      {
        $set: {
          "sessions.$.prevTokenHash": incomingHash,
          "sessions.$.prevRotatedAt": now,
          "sessions.$.tokenHash": nextHash,
          "sessions.$.graceValidHashes": [nextHash],
          "sessions.$.lastUsedAt": now,
          "sessions.$.expiresAt": nextExpiresAt,
        },
      },
      { new: true }
    )
      .select("-password -sessions -tokenVersion")
      .lean();

    if (rotatedUser) {
      const accessToken = signAccessToken({
        userId: rotatedUser._id,
        tokenVersion: decoded.tv,
        sessionId: String(decoded.sid),
      });

      return res
        .status(200)
        .cookie(REFRESH_COOKIE_NAME, nextRefreshToken, getRefreshCookieOptions(req))
        .json({
          success: true,
          accessToken,
          user: sanitizeUser(rotatedUser),
        });
    }

    // Atomic grace-window recovery (concurrent tabs OR lost HTTP response after rotation):
    // Keeps prevTokenHash & prevRotatedAt anchored so grace window NEVER extends past 15s,
    // atomically $addToSet's nextHash (capped < 10) and emits Set-Cookie so dropped responses recover.
    const graceCutoff = new Date(nowMs - ROTATION_GRACE_WINDOW_MS);
    const graceRotatedUser = await User.findOneAndUpdate(
      {
        _id: decoded.userId,
        tokenVersion: decoded.tv,
        sessions: {
          $elemMatch: {
            sessionId: String(decoded.sid),
            familyId: String(decoded.fid),
            prevTokenHash: incomingHash,
            prevRotatedAt: { $gt: graceCutoff },
            expiresAt: { $gt: now },
            "graceValidHashes.9": { $exists: false },
          },
        },
      },
      {
        $set: {
          "sessions.$.tokenHash": nextHash,
          "sessions.$.lastUsedAt": now,
          "sessions.$.expiresAt": nextExpiresAt,
        },
        $addToSet: {
          "sessions.$.graceValidHashes": nextHash,
        },
      },
      { new: true }
    )
      .select("-password -sessions -tokenVersion")
      .lean();

    if (graceRotatedUser) {
      const accessToken = signAccessToken({
        userId: graceRotatedUser._id,
        tokenVersion: decoded.tv,
        sessionId: String(decoded.sid),
      });

      return res
        .status(200)
        .cookie(REFRESH_COOKIE_NAME, nextRefreshToken, getRefreshCookieOptions(req))
        .json({
          success: true,
          accessToken,
          user: sanitizeUser(graceRotatedUser),
          rotatedWithinGrace: true,
        });
    }

    const user = await User.findById(decoded.userId)
      .select("fullName username profilePhoto gender userStatus tokenVersion sessions")
      .lean();

    if (!user) {
      clearAuthCookies(res, req);
      return res.status(401).json({
        message: "User not found",
        success: false,
      });
    }

    const tokenVersion = Number(user.tokenVersion ?? 0);
    if (decoded.tv !== tokenVersion) {
      clearAuthCookies(res, req);
      return res.status(401).json({
        message: "Session version revoked",
        success: false,
      });
    }

    const session = (Array.isArray(user.sessions) ? user.sessions : []).find(
      (s) =>
        String(s.sessionId) === String(decoded.sid) &&
        String(s.familyId) === String(decoded.fid)
    );

    if (!session) {
      clearAuthCookies(res, req);
      return res.status(401).json({
        message: "Session expired or revoked",
        success: false,
      });
    }

    if (session.expiresAt && new Date(session.expiresAt).getTime() <= Date.now()) {
      await User.updateOne(
        { _id: decoded.userId },
        { $pull: { sessions: { sessionId: String(decoded.sid) } } }
      );
      clearAuthCookies(res, req);
      return res.status(401).json({
        message: "Session expired or revoked",
        success: false,
      });
    }

    // Reuse outside grace window: atomically revoke ONLY this refresh token family
    await User.updateOne(
      { _id: decoded.userId },
      { $pull: { sessions: { familyId: String(decoded.fid) } } }
    );
    disconnectUserSessionSockets(
      user._id,
      decoded.sid,
      "Refresh token reuse detected"
    );
    clearAuthCookies(res, req);
    return res.status(401).json({
      message: "Session revoked due to refresh token reuse",
      code: "TOKEN_REUSE_DETECTED",
      success: false,
    });
  } catch (error) {
    console.log("Refresh error:", error);
    return res.status(500).json({ message: "Internal server error", success: false });
  }
};

export const logout = async (req, res) => {
  try {
    setNoStoreHeaders(res);
    const csrf = verifyCsrfForCookieAuth(req);
    if (!csrf.ok) {
      return res.status(403).json({
        message: `CSRF check failed: ${csrf.reason}`,
        success: false,
      });
    }

    let userId = null;
    let sessionId = null;
    const secret = process.env.JWT_SECRET_KEY;

    const rawRefreshToken = req.cookies?.[REFRESH_COOKIE_NAME];
    if (rawRefreshToken && secret) {
      try {
        const decodedRefresh = jwt.verify(rawRefreshToken, secret, {
          ignoreExpiration: true,
        });
        if (decodedRefresh?.typ === "refresh" && decodedRefresh?.userId && decodedRefresh?.sid) {
          userId = String(decodedRefresh.userId);
          sessionId = String(decodedRefresh.sid);
        }
      } catch {}
    }

    if ((!userId || !sessionId) && secret) {
      const authHeader = req.headers.authorization || req.headers.Authorization;
      const bearer =
        typeof authHeader === "string" && authHeader.startsWith("Bearer ")
          ? authHeader.slice(7).trim()
          : null;
      if (bearer) {
        try {
          const decodedAccess = jwt.verify(bearer, secret, {
            ignoreExpiration: true,
          });
          if (decodedAccess?.typ === "access" && decodedAccess?.userId && decodedAccess?.sid) {
            userId = String(decodedAccess.userId);
            sessionId = String(decodedAccess.sid);
          }
        } catch {}
      }
    }

    if (userId && sessionId) {
      await User.updateOne(
        { _id: userId },
        { $pull: { sessions: { sessionId: String(sessionId) } } }
      );
      disconnectUserSessionSockets(userId, sessionId, "Logged out");
    }

    clearAuthCookies(res, req);
    return res.status(200).json({
      message: "Logged out successfully.",
      success: true,
    });
  } catch (error) {
    console.log("Logout error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const logoutAll = async (req, res) => {
  try {
    setNoStoreHeaders(res);
    await User.updateOne(
      { _id: req.id },
      { $inc: { tokenVersion: 1 }, $set: { sessions: [] } }
    );
    disconnectAllUserSockets(req.id, "Logged out from all devices");
    clearAuthCookies(res, req);
    return res.status(200).json({
      message: "Logged out from all devices.",
      success: true,
    });
  } catch (error) {
    console.log("Logout all error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const getMe = async (req, res) => {
  try {
    setNoStoreHeaders(res);
    const user = await User.findById(req.id)
      .select("-password -sessions -tokenVersion")
      .lean();
    if (!user) {
      return res.status(404).json({ message: "User not found", success: false });
    }
    return res.status(200).json({
      user: sanitizeUser(user),
      success: true,
    });
  } catch (error) {
    console.log("getMe error:", error);
    return res.status(500).json({ message: "Internal server error", success: false });
  }
};

// Returns ONLY accepted friends of the logged-in user
// If 0 friends accepted, returns empty array [] (clean inbox)
export const getOtherUsers = async (req, res) => {
  try {
    setNoStoreHeaders(res);
    const loggedInUserId = req.id;
    const loggedInUser = await User.findById(loggedInUserId)
      .populate({
        path: "friends",
        select: "-password -sessions -tokenVersion",
      })
      .lean();

    if (!loggedInUser || !loggedInUser.friends || loggedInUser.friends.length === 0) {
      return res.status(200).json([]);
    }

    const sanitizedFriends = loggedInUser.friends.map((friend) =>
      sanitizeUser(friend)
    );

    return res.status(200).json(sanitizedFriends);
  } catch (error) {
    console.log("getOtherUsers error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// Search users across the platform with relationship status (friend, sent, received, none)
export const searchUsers = async (req, res) => {
  try {
    setNoStoreHeaders(res);
    const loggedInUserId = req.id;
    const query = req.query.query ? req.query.query.trim() : "";

    if (!query) {
      return res.status(200).json([]);
    }

    const safePattern = escapeRegex(query);

    // Find current user to check friends list
    const currentUser = await User.findById(loggedInUserId).select("friends").lean();
    const currentFriendIds = (currentUser?.friends || []).map((id) =>
      id.toString()
    );

    // Search users by fullName or username excluding self
    const matchedUsers = await User.find({
      _id: { $ne: loggedInUserId },
      $or: [
        { fullName: { $regex: safePattern, $options: "i" } },
        { username: { $regex: safePattern, $options: "i" } },
      ],
    })
      .select("-password -sessions -tokenVersion")
      .limit(20)
      .lean();

    if (matchedUsers.length === 0) {
      return res.status(200).json([]);
    }

    const userIds = matchedUsers.map((u) => u._id);

    // Check pending requests in both directions
    const [sentRequests, receivedRequests] = await Promise.all([
      FriendRequest.find({
        sender: loggedInUserId,
        receiver: { $in: userIds },
        status: "pending",
      }).lean(),
      FriendRequest.find({
        sender: { $in: userIds },
        receiver: loggedInUserId,
        status: "pending",
      }).lean(),
    ]);

    const sentMap = new Map();
    sentRequests.forEach((req) => {
      sentMap.set(req.receiver.toString(), req._id);
    });

    const receivedMap = new Map();
    receivedRequests.forEach((req) => {
      receivedMap.set(req.sender.toString(), req._id);
    });

    const results = matchedUsers.map((u) => {
      const uIdStr = u._id.toString();
      let status = "none";
      let requestId = null;

      if (currentFriendIds.includes(uIdStr)) {
        status = "friends";
      } else if (sentMap.has(uIdStr)) {
        status = "sent";
        requestId = sentMap.get(uIdStr);
      } else if (receivedMap.has(uIdStr)) {
        status = "received";
        requestId = receivedMap.get(uIdStr);
      }

      return {
        ...sanitizeUser(u),
        relationship: status,
        requestId,
      };
    });

    return res.status(200).json(results);
  } catch (error) {
    console.error("searchUsers error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// Send a friend request
export const sendFriendRequest = async (req, res) => {
  try {
    const senderId = req.id;
    const receiverId = req.params.id;

    if (!mongoose.Types.ObjectId.isValid(String(receiverId || ""))) {
      return res.status(400).json({ message: "Invalid user ID." });
    }

    if (senderId === receiverId) {
      return res
        .status(400)
        .json({ message: "You cannot send a friend request to yourself." });
    }

    const [sender, receiver] = await Promise.all([
      User.findById(senderId),
      User.findById(receiverId),
    ]);

    if (!receiver) {
      return res.status(404).json({ message: "User not found." });
    }

    // Check if already friends
    const isFriend = sender.friends?.some(
      (fId) => fId.toString() === receiverId.toString()
    );
    if (isFriend) {
      return res.status(400).json({ message: "You are already friends." });
    }

    // Check if a request already exists between them
    const existingSent = await FriendRequest.findOne({
      sender: senderId,
      receiver: receiverId,
      status: "pending",
    });

    if (existingSent) {
      return res
        .status(200)
        .json({ message: "Friend request already sent.", request: existingSent });
    }

    // If receiver already sent a request to sender, auto-accept it!
    const reversePending = await FriendRequest.findOne({
      sender: receiverId,
      receiver: senderId,
      status: "pending",
    });

    if (reversePending) {
      reversePending.status = "accepted";
      await reversePending.save();

      await Promise.all([
        User.findByIdAndUpdate(senderId, { $addToSet: { friends: receiverId } }),
        User.findByIdAndUpdate(receiverId, { $addToSet: { friends: senderId } }),
      ]);
      invalidateRelatedPeersCache([senderId, receiverId]);

      io.to(`user:${String(receiverId)}`).emit("friendRequestAccepted", {
        friend: sanitizeUser(sender),
      });
      io.to(`user:${String(senderId)}`).emit("friendRequestAccepted", {
        friend: sanitizeUser(receiver),
      });

      return res.status(200).json({
        message: "You are now friends!",
        status: "accepted",
        friend: sanitizeUser(receiver),
      });
    }

    // Create new friend request (catch unique pending index duplicate races gracefully)
    let newRequest;
    try {
      newRequest = await FriendRequest.create({
        sender: senderId,
        receiver: receiverId,
        status: "pending",
      });
    } catch (dupErr) {
      if (dupErr?.code === 11000) {
        const racedExisting = await FriendRequest.findOne({
          sender: senderId,
          receiver: receiverId,
          status: "pending",
        });
        return res.status(200).json({
          message: "Friend request already sent.",
          request: racedExisting,
        });
      }
      throw dupErr;
    }

    // Real-time multi-tab socket notification to receiver
    io.to(`user:${String(receiverId)}`).emit("newFriendRequest", {
      _id: newRequest._id,
      sender: sanitizeUser(sender),
      createdAt: newRequest.createdAt,
    });

    return res.status(201).json({
      message: "Friend request sent successfully!",
      request: newRequest,
    });
  } catch (error) {
    console.error("sendFriendRequest error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// Accept a friend request
export const acceptFriendRequest = async (req, res) => {
  try {
    const loggedInUserId = req.id;
    const { requestId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(String(requestId || ""))) {
      return res.status(400).json({ message: "Invalid request ID." });
    }

    const requestDoc = await FriendRequest.findById(requestId);
    if (!requestDoc) {
      return res.status(404).json({ message: "Friend request not found." });
    }
    if (String(requestDoc.receiver) !== String(loggedInUserId)) {
      return res.status(403).json({ message: "Unauthorized to accept this friend request." });
    }

    const request = await FriendRequest.findOneAndUpdate(
      {
        _id: requestId,
        receiver: loggedInUserId,
        status: "pending",
      },
      { $set: { status: "accepted" } },
      { new: true }
    ).populate("sender", "-password -sessions -tokenVersion");

    if (!request) {
      return res
        .status(409)
        .json({ message: "Friend request already processed." });
    }

    const senderId = request.sender._id;

    // Add both users to each other's friends array
    await Promise.all([
      User.findByIdAndUpdate(loggedInUserId, {
        $addToSet: { friends: senderId },
      }),
      User.findByIdAndUpdate(senderId, {
        $addToSet: { friends: loggedInUserId },
      }),
    ]);
    invalidateRelatedPeersCache([loggedInUserId, senderId]);

    const loggedInUser = await User.findById(loggedInUserId).select("-password -sessions -tokenVersion");

    // Real-time multi-tab notification to both users
    io.to(`user:${String(senderId)}`).emit("friendRequestAccepted", {
      friend: sanitizeUser(loggedInUser),
      requestId: request._id,
    });
    io.to(`user:${String(loggedInUserId)}`).emit("friendRequestAccepted", {
      friend: sanitizeUser(request.sender),
      requestId: request._id,
    });

    return res.status(200).json({
      message: "Friend request accepted!",
      friend: sanitizeUser(request.sender),
    });
  } catch (error) {
    console.error("acceptFriendRequest error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// Reject a friend request
export const rejectFriendRequest = async (req, res) => {
  try {
    const loggedInUserId = req.id;
    const { requestId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(String(requestId || ""))) {
      return res.status(400).json({ message: "Invalid request ID." });
    }

    const requestDoc = await FriendRequest.findById(requestId);
    if (!requestDoc) {
      return res.status(404).json({ message: "Friend request not found." });
    }
    if (String(requestDoc.receiver) !== String(loggedInUserId)) {
      return res.status(403).json({ message: "Unauthorized to reject this friend request." });
    }

    const deleted = await FriendRequest.findOneAndDelete({
      _id: requestId,
      receiver: loggedInUserId,
      status: "pending",
    });

    if (!deleted) {
      return res.status(409).json({ message: "Friend request already processed." });
    }

    io.to(`user:${String(deleted.sender)}`).emit("friendRequestRemoved", {
      requestId: deleted._id,
    });

    return res.status(200).json({ message: "Friend request declined." });
  } catch (error) {
    console.error("rejectFriendRequest error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// Cancel an outgoing sent request
export const cancelFriendRequest = async (req, res) => {
  try {
    const loggedInUserId = req.id;
    const { requestId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(String(requestId || ""))) {
      return res.status(400).json({ message: "Invalid request ID." });
    }

    const requestDoc = await FriendRequest.findById(requestId);
    if (!requestDoc) {
      return res.status(404).json({ message: "Friend request not found." });
    }
    if (String(requestDoc.sender) !== String(loggedInUserId)) {
      return res.status(403).json({ message: "Unauthorized to cancel this friend request." });
    }

    const deleted = await FriendRequest.findOneAndDelete({
      _id: requestId,
      sender: loggedInUserId,
      status: "pending",
    });

    if (!deleted) {
      return res.status(409).json({ message: "Friend request already processed." });
    }

    io.to(`user:${String(deleted.receiver)}`).emit("friendRequestRemoved", {
      requestId: deleted._id,
    });

    return res.status(200).json({ message: "Friend request cancelled." });
  } catch (error) {
    console.error("cancelFriendRequest error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// Get all pending friend requests (received and sent)
export const getFriendRequests = async (req, res) => {
  try {
    setNoStoreHeaders(res);
    const loggedInUserId = req.id;

    const [received, sent] = await Promise.all([
      FriendRequest.find({
        receiver: loggedInUserId,
        status: "pending",
      })
        .populate("sender", "fullName username profilePhoto gender")
        .sort({ createdAt: -1 })
        .lean(),
      FriendRequest.find({
        sender: loggedInUserId,
        status: "pending",
      })
        .populate("receiver", "fullName username profilePhoto gender")
        .sort({ createdAt: -1 })
        .lean(),
    ]);

    const sanitizedReceived = received.map((item) => ({
      _id: item._id,
      createdAt: item.createdAt,
      sender: sanitizeUser(item.sender),
    }));

    const sanitizedSent = sent.map((item) => ({
      _id: item._id,
      createdAt: item.createdAt,
      receiver: sanitizeUser(item.receiver),
    }));

    return res.status(200).json({
      received: sanitizedReceived,
      sent: sanitizedSent,
    });
  } catch (error) {
    console.error("getFriendRequests error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// Update user's profile photo permanently
export const updateProfilePhoto = async (req, res) => {
  try {
    const userId = req.id;
    const { profilePhoto, fullName } = req.body;

    if (!profilePhoto && !fullName) {
      return res.status(400).json({ message: "Please provide a photo or name to update." });
    }

    const updateFields = {};
    if (profilePhoto) updateFields.profilePhoto = profilePhoto;
    if (fullName && fullName.trim()) updateFields.fullName = fullName.trim();

    const updatedUser = await User.findByIdAndUpdate(
      userId,
      { $set: updateFields },
      { new: true }
    ).select("-password -sessions -tokenVersion");

    if (!updatedUser) {
      return res.status(404).json({ message: "User not found." });
    }

    const sanitized = sanitizeUser(updatedUser);
    const friendRooms = [
      `user:${String(sanitized._id)}`,
      ...((updatedUser.friends || []).map((fId) => `user:${String(fId)}`)),
    ];

    // Broadcast update strictly to friends + self via Socket.IO
    io.to(friendRooms).emit("userProfileUpdated", {
      userId: sanitized._id,
      profilePhoto: sanitized.profilePhoto,
      fullName: sanitized.fullName,
    });

    return res.status(200).json({
      message: "Profile photo updated successfully!",
      user: sanitized,
    });
  } catch (error) {
    console.error("updateProfilePhoto error:", error);
    return res.status(500).json({ message: "Failed to update profile photo." });
  }
};

// Reset profile photo to default Dicebear avatar
export const resetProfilePhoto = async (req, res) => {
  try {
    const userId = req.id;
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ message: "User not found." });
    }

    const seed = encodeURIComponent(user.username || user.fullName || "User");
    const defaultPhoto =
      user.gender === "female"
        ? `https://api.dicebear.com/10.x/lorelei/svg?seed=${seed}`
        : `https://api.dicebear.com/10.x/personas/svg?seed=${seed}`;

    user.profilePhoto = defaultPhoto;
    await user.save();

    const sanitized = sanitizeUser(user);
    const friendRooms = [
      `user:${String(sanitized._id)}`,
      ...((user.friends || []).map((fId) => `user:${String(fId)}`)),
    ];

    io.to(friendRooms).emit("userProfileUpdated", {
      userId: sanitized._id,
      profilePhoto: sanitized.profilePhoto,
      fullName: sanitized.fullName,
    });

    return res.status(200).json({
      message: "Profile photo reset to default avatar.",
      user: sanitized,
    });
  } catch (error) {
    console.error("resetProfilePhoto error:", error);
    return res.status(500).json({ message: "Failed to reset profile photo." });
  }
};

// Update user active presence status: "Online" | "Away" | "Offline"
export const updateUserStatus = async (req, res) => {
  try {
    const userId = req.id;
    const { userStatus } = req.body;

    const validStatuses = ["Online", "Away", "Offline"];
    if (!userStatus || !validStatuses.includes(userStatus)) {
      return res.status(400).json({
        message: "Invalid status. Must be Online, Away, or Offline.",
        success: false,
      });
    }

    const updatedUser = await User.findByIdAndUpdate(
      userId,
      { $set: { userStatus } },
      { new: true }
    ).select("-password -sessions -tokenVersion");

    if (!updatedUser) {
      return res.status(404).json({ message: "User not found.", success: false });
    }

    const sanitized = sanitizeUser(updatedUser);
    const friendRooms = [
      `user:${String(sanitized._id)}`,
      ...((updatedUser.friends || []).map((fId) => `user:${String(fId)}`)),
    ];

    // Broadcast status change strictly to friends + self
    io.to(friendRooms).emit("userStatusChanged", {
      userId: sanitized._id,
      userStatus: sanitized.userStatus,
    });

    return res.status(200).json({
      message: `Status updated to ${userStatus}`,
      success: true,
      userStatus: sanitized.userStatus,
      user: sanitized,
    });
  } catch (error) {
    console.error("updateUserStatus error:", error);
    return res.status(500).json({
      message: error?.message || "Failed to update status.",
      success: false,
    });
  }
};

// Authenticated ICE (STUN + env-backed TURN) configuration for WebRTC calls
export const getIceServersConfig = async (req, res) => {
  try {
    setNoStoreHeaders(res);
    const iceServers = [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
      { urls: "stun:stun2.l.google.com:19302" },
      { urls: "stun:stun.cloudflare.com:3478" },
    ];

    const turnUrls = (process.env.TURN_URLS || "")
      .split(",")
      .map((u) => u.trim())
      .filter(Boolean);

    if (turnUrls.length > 0) {
      const staticSecret = process.env.TURN_STATIC_SECRET;
      if (staticSecret && req.id) {
        const expiry = Math.floor(Date.now() / 1000) + 3600;
        const username = `${expiry}:${String(req.id)}`;
        const credential = crypto
          .createHmac("sha1", staticSecret)
          .update(username)
          .digest("base64");
        iceServers.push({ urls: turnUrls, username, credential });
      } else if (process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
        iceServers.push({
          urls: turnUrls,
          username: process.env.TURN_USERNAME,
          credential: process.env.TURN_CREDENTIAL,
        });
      }
    }

    return res.status(200).json({
      success: true,
      iceServers,
      iceCandidatePoolSize: 10,
    });
  } catch (error) {
    console.error("getIceServersConfig error:", error);
    return res.status(500).json({ message: "Failed to load ICE configuration", success: false });
  }
};


