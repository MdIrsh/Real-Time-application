import { Server } from "socket.io";
import http from "http";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { User } from "../models/userModel.js";
import { Group } from "../models/groupModel.js";
import { Message } from "../models/messageModel.js";
import { corsOptions } from "../config/cors.js";
import { isSessionActiveOnUser } from "../utils/authTokens.js";
import { logger } from "../utils/logger.js";

const app = express();

const server = http.createServer(app);
const io = new Server(server, {
  cors: corsOptions,
});

const userSocketMap = {}; // { userId: latestSocketId } (legacy helper compatibility)
const userSocketsMap = new Map(); // { userId: Set<socketId> } (multi-tab tracking)
const userStatusMap = new Map(); // Bounded active user statuses: { userId -> "Online" | "Away" } (Offline removed)
const userRelatedPeersCache = new Map(); // Bounded short-TTL peer adjacency cache: userId -> { ids, fetchedAt }
const pendingPeersFetch = new Map(); // Single-flight in-progress fetch deduplication
const PEERS_CACHE_TTL_MS = 15 * 1000;
const MAX_IN_MEMORY_USERS = 10000;
const groupCallRooms = {}; // { roomId: { [socketId]: { user, socketId, isMuted, isVideoOff } } }
const groupCallCreators = {}; // { roomId: creatorUserId }
const groupCallInvites = {}; // { roomId: Set<userId> }
const activeDirectCalls = new Map(); // pairKey ("min:max") -> { callerId, calleeId, state, createdAt }

export const invalidateRelatedPeersCache = (userIds = []) => {
  for (const id of userIds || []) {
    if (id) userRelatedPeersCache.delete(String(id));
  }
};

// Periodic sweep for expired ringing calls & stale peer caches (unref so it never blocks shutdown)
const socketSweeperTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, sess] of activeDirectCalls.entries()) {
    if (sess.state === "ringing" && now - (sess.createdAt || 0) > 90 * 1000) {
      activeDirectCalls.delete(key);
    }
  }
  for (const [uid, entry] of userRelatedPeersCache.entries()) {
    if (now - entry.fetchedAt > PEERS_CACHE_TTL_MS * 2) {
      userRelatedPeersCache.delete(uid);
    }
  }
}, 60 * 1000);
if (typeof socketSweeperTimer.unref === "function") {
  socketSweeperTimer.unref();
}

const isValidId = (id) => mongoose.Types.ObjectId.isValid(String(id || ""));
const getCallPairKey = (id1, id2) => [String(id1), String(id2)].sort().join(":");
const RINGING_TTL_MS = 90 * 1000;
const findUserActiveCall = (uid, excludePairKey = null) => {
  const uidStr = String(uid);
  const now = Date.now();
  for (const [key, sess] of activeDirectCalls.entries()) {
    if (sess.state === "ringing" && now - (sess.createdAt || 0) > RINGING_TTL_MS) {
      activeDirectCalls.delete(key);
      continue;
    }
    if (excludePairKey && key === excludePairKey) continue;
    if (sess.callerId === uidStr || sess.calleeId === uidStr) {
      return { key, sess };
    }
  }
  return null;
};
const isValidRoomId = (roomId) =>
  typeof roomId === "string" && /^[a-zA-Z0-9_-]{3,96}$/.test(roomId);
const isValidCallType = (callType) =>
  callType === undefined || callType === null || callType === "audio" || callType === "video";
const isValidSignalPayload = (sig) => {
  if (!sig || typeof sig !== "object" || Array.isArray(sig)) return false;
  try {
    return JSON.stringify(sig).length <= 65536;
  } catch {
    return false;
  }
};
const isValidIceCandidate = (cand) => {
  if (!cand || typeof cand !== "object" || Array.isArray(cand)) return false;
  try {
    return JSON.stringify(cand).length <= 8192;
  } catch {
    return false;
  }
};

const cleanupGroupRoomIfEmpty = (roomId) => {
  if (groupCallRooms[roomId] && Object.keys(groupCallRooms[roomId]).length === 0) {
    delete groupCallRooms[roomId];
    delete groupCallCreators[roomId];
    delete groupCallInvites[roomId];
  }
};

const areUsersMutualFriends = async (uidA, uidB) => {
  if (!isValidId(uidA) || !isValidId(uidB)) return false;
  const [userA, userB] = await Promise.all([
    User.findById(uidA).select("friends").lean(),
    User.findById(uidB).select("friends").lean(),
  ]);
  if (!userA || !userB) return false;
  const aHasB = Boolean(userA.friends?.some((f) => String(f) === String(uidB)));
  const bHasA = Boolean(userB.friends?.some((f) => String(f) === String(uidA)));
  return aHasB && bHasA;
};

const getRelatedUserIds = async (userId, { allowCache = false } = {}) => {
  const uidStr = String(userId);
  const now = Date.now();
  if (allowCache) {
    const cached = userRelatedPeersCache.get(uidStr);
    if (cached && now - cached.fetchedAt < PEERS_CACHE_TTL_MS) {
      return cached.ids;
    }
    if (pendingPeersFetch.has(uidStr)) {
      return pendingPeersFetch.get(uidStr);
    }
  }

  const fetchPromise = (async () => {
    const related = new Set([uidStr]);
    try {
      const [userDoc, myGroups] = await Promise.all([
        User.findById(userId).select("friends").lean(),
        typeof Group.find === "function"
          ? Group.find({ participants: userId }).select("participants").lean()
          : Promise.resolve([]),
      ]);
      for (const fId of userDoc?.friends || []) {
        if (fId) related.add(String(fId));
      }
      for (const grp of myGroups || []) {
        for (const pId of grp?.participants || []) {
          if (pId) related.add(String(pId));
        }
      }
    } catch {}
    const ids = Array.from(related);
    if (userRelatedPeersCache.size >= MAX_IN_MEMORY_USERS) {
      const oldestKey = userRelatedPeersCache.keys().next().value;
      if (oldestKey) userRelatedPeersCache.delete(oldestKey);
    }
    userRelatedPeersCache.set(uidStr, { ids, fetchedAt: Date.now() });
    return ids;
  })();

  if (allowCache) {
    pendingPeersFetch.set(uidStr, fetchPromise);
  }
  try {
    return await fetchPromise;
  } finally {
    if (pendingPeersFetch.get(uidStr) === fetchPromise) {
      pendingPeersFetch.delete(uidStr);
    }
  }
};

const getRelatedUserRooms = async (userId, opts = {}) => {
  const ids = await getRelatedUserIds(userId, opts);
  return ids.map((id) => `user:${id}`);
};

const emitScopedOnlineToUser = async (targetUserId, { allowCache = true } = {}) => {
  try {
    const ids = await getRelatedUserIds(targetUserId, { allowCache });
    const scopedOnline = ids.filter((id) => Boolean(userSocketMap[id]));
    io.to(`user:${String(targetUserId)}`).emit("getOnlineUsers", scopedOnline);
  } catch {}
};

export const getReceiverSocketId = (receiverId) => {
  if (!receiverId) return null;
  const idStr = typeof receiverId === "object" ? String(receiverId._id || receiverId) : String(receiverId);
  return userSocketMap[idStr] || null;
};

const isUserOnline = (targetUserId) => {
  if (!targetUserId) return false;
  const idStr = String(targetUserId);
  const roomSize = io.sockets.adapter.rooms.get(`user:${idStr}`)?.size || 0;
  return roomSize > 0 || Boolean(userSocketMap[idStr]);
};

const parseCookieToken = (cookieHeader = "") => {
  if (!cookieHeader || typeof cookieHeader !== "string") return null;
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    if (key === "token") {
      try {
        return decodeURIComponent(trimmed.slice(eqIndex + 1).trim());
      } catch {
        return trimmed.slice(eqIndex + 1).trim();
      }
    }
  }
  return null;
};

const extractSocketToken = (socket) => {
  const authToken = socket.handshake.auth?.token;
  if (authToken && typeof authToken === "string" && authToken.trim()) {
    return authToken.startsWith("Bearer ") ? authToken.slice(7).trim() : authToken.trim();
  }

  const authHeader =
    socket.handshake.headers?.authorization || socket.handshake.headers?.Authorization;
  if (authHeader && typeof authHeader === "string" && authHeader.trim()) {
    return authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : authHeader.trim();
  }

  const cookieToken = parseCookieToken(socket.handshake.headers?.cookie);
  if (cookieToken && cookieToken.trim()) {
    return cookieToken.trim();
  }

  return null;
};

// Socket.IO JWT Handshake Authentication (Never trust query.userId)
io.use(async (socket, next) => {
  try {
    const token = extractSocketToken(socket);
    if (!token) {
      return next(new Error("Authentication error: Missing token"));
    }

    const secret = process.env.JWT_SECRET_KEY;
    if (!secret) {
      return next(new Error("Authentication error: Server misconfigured"));
    }

    const decoded = jwt.verify(token, secret);
    const userId = decoded?.userId ? String(decoded.userId) : "";
    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return next(new Error("Authentication error: Invalid token payload"));
    }

    const user = await User.findById(userId)
      .select("tokenVersion sessions")
      .lean();
    const sessionCheck = isSessionActiveOnUser(user, decoded, {
      expectedType: "access",
    });
    if (!sessionCheck.valid) {
      return next(new Error(`Authentication error: ${sessionCheck.reason}`));
    }

    socket.userId = userId;
    socket.sessionId = String(decoded.sid);
    return next();
  } catch (err) {
    return next(new Error("Authentication error: Invalid or expired token"));
  }
});

export const disconnectUserSessionSockets = (
  userId,
  sessionId,
  reason = "Session revoked"
) => {
  if (!userId || !sessionId) return 0;
  const uid = String(userId);
  const sid = String(sessionId);
  let disconnected = 0;
  for (const sock of io.sockets?.sockets?.values() || []) {
    if (String(sock.userId) === uid && String(sock.sessionId) === sid) {
      try {
        sock.emit("auth:session_revoked", { reason, sessionId: sid });
      } catch {}
      sock.disconnect(true);
      disconnected += 1;
    }
  }
  return disconnected;
};

export const disconnectAllUserSockets = (
  userId,
  reason = "All sessions revoked"
) => {
  if (!userId) return 0;
  const uid = String(userId);
  let disconnected = 0;
  for (const sock of io.sockets?.sockets?.values() || []) {
    if (String(sock.userId) === uid) {
      try {
        sock.emit("auth:session_revoked", { reason });
      } catch {}
      sock.disconnect(true);
      disconnected += 1;
    }
  }
  return disconnected;
};

io.on("connection", (socket) => {
  const userId = socket.userId;
  logger.info("socket.connected", { socketId: socket.id, userId });

  socket.join(`user:${userId}`);
  if (socket.sessionId) {
    socket.join(`session:${userId}:${socket.sessionId}`);
  }
  if (!userSocketsMap.has(userId)) {
    userSocketsMap.set(userId, new Set());
  }
  userSocketsMap.get(userId).add(socket.id);
  userSocketMap[userId] = socket.id;

  const existingStatus = userStatusMap.get(userId);
  if (!existingStatus || existingStatus === "Offline") {
    if (userStatusMap.size >= MAX_IN_MEMORY_USERS && !userStatusMap.has(userId)) {
      const firstKey = userStatusMap.keys().next().value;
      if (firstKey) userStatusMap.delete(firstKey);
    }
    userStatusMap.set(userId, "Online");
  }

  // Register ALL event listeners synchronously before async presence broadcasts
  // Real-time custom user presence status (Online, Away, Offline)
  socket.on("changeUserStatus", async ({ userStatus } = {}) => {
    try {
      const validStatuses = ["Online", "Away", "Offline"];
      if (!userStatus || !validStatuses.includes(userStatus)) return;
      const currentUserId = socket.userId;
      userStatusMap.set(currentUserId, userStatus);
      try {
        await User.findByIdAndUpdate(currentUserId, { userStatus });
      } catch (dbErr) {
        logger.error("socket.changeUserStatus.db_error", { error: dbErr?.message });
      }
      const relatedRooms = await getRelatedUserRooms(currentUserId, { allowCache: true });
      io.to(relatedRooms).emit("userStatusChanged", {
        userId: currentUserId,
        userStatus,
      });
    } catch (err) {
      logger.error("socket.changeUserStatus.error", { error: err?.message });
    }
  });

  // WebRTC Calling Signaling Events (Locked to Accepted Friends + Verified Caller Identity + Active Call Session)
  socket.on("callUser", async ({ userToCall, signalData, callType } = {}) => {
    try {
      const callerId = socket.userId;
      if (
        !callerId ||
        !isValidId(userToCall) ||
        String(userToCall) === callerId ||
        !isValidCallType(callType) ||
        !isValidSignalPayload(signalData)
      ) {
        logger.warn("socket.callUser.rejected", { callerId, reason: "invalid_payload" });
        socket.emit("callUnavailable", { message: "Invalid call request." });
        return;
      }

      const [caller, callee] = await Promise.all([
        User.findById(callerId)
          .select("friends fullName username profilePhoto gender userStatus")
          .lean(),
        User.findById(userToCall).select("friends").lean(),
      ]);

      if (!caller || !callee) {
        socket.emit("callUnavailable", { message: "User account not found." });
        return;
      }

      const isFriend =
        caller.friends?.some((fId) => fId.toString() === userToCall.toString()) &&
        callee.friends?.some((fId) => fId.toString() === callerId);
      if (!isFriend) {
        socket.emit("callUnavailable", {
          message: "Calling is locked. You must be accepted friends to call.",
        });
        return;
      }

      const verifiedFrom = {
        _id: String(caller._id),
        fullName: caller.fullName,
        username: caller.username,
        profilePhoto: caller.profilePhoto,
        gender: caller.gender,
        userStatus: caller.userStatus || "Online",
      };

      const targetIdStr = String(userToCall);
      const pairKey = getCallPairKey(callerId, targetIdStr);

      if (findUserActiveCall(callerId, pairKey)) {
        socket.emit("callUnavailable", {
          message: "You are already on another active call.",
          busy: true,
        });
        return;
      }

      const existingPair = activeDirectCalls.get(pairKey);
      if (existingPair) {
        if (existingPair.state === "connected") {
          socket.emit("callUnavailable", {
            message: "Call is already connected.",
            busy: true,
          });
          return;
        }
        if (existingPair.callerId === targetIdStr) {
          socket.emit("callUnavailable", {
            message: "This friend is already calling you.",
            collision: true,
          });
          return;
        }
      }

      if (findUserActiveCall(targetIdStr, pairKey)) {
        socket.emit("callUnavailable", {
          message: "User is busy on another call.",
          busy: true,
        });
        return;
      }

      if (isUserOnline(targetIdStr)) {
        activeDirectCalls.set(pairKey, {
          callerId,
          calleeId: targetIdStr,
          callerSocketId: socket.id,
          calleeSocketId: null,
          state: "ringing",
          createdAt: Date.now(),
        });
        io.to(`user:${targetIdStr}`).emit("incomingCall", {
          signal: signalData,
          from: verifiedFrom,
          callType: callType || "video",
        });
      } else {
        socket.emit("callUnavailable", { message: "User is currently offline." });
      }
    } catch (e) {
      console.error("callUser socket error:", e);
      socket.emit("callUnavailable", { message: "Failed to connect call." });
    }
  });

  socket.on("answerCall", ({ to, signal } = {}) => {
    if (!isValidId(to) || !isValidSignalPayload(signal)) return;
    const pairKey = getCallPairKey(socket.userId, to);
    const session = activeDirectCalls.get(pairKey);
    if (!session || session.calleeId !== socket.userId || session.callerId !== String(to)) {
      socket.emit("callUnavailable", { message: "No authorized incoming call found." });
      return;
    }
    if (session.state === "connected" && session.calleeSocketId && session.calleeSocketId !== socket.id) {
      socket.emit("callUnavailable", { message: "Call already answered on another tab." });
      return;
    }
    session.state = "connected";
    session.calleeSocketId = socket.id;
    io.to(`user:${String(to)}`).emit("callAccepted", { signal });
    socket.to(`user:${socket.userId}`).emit("callHandledElsewhere", {
      action: "answered",
      peerId: String(to),
    });
  });

  socket.on("callRenegotiate", ({ to, signal } = {}) => {
    if (!isValidId(to) || !isValidSignalPayload(signal)) return;
    const pairKey = getCallPairKey(socket.userId, to);
    const session = activeDirectCalls.get(pairKey);
    if (!session || session.state !== "connected") return;
    if (session.callerId !== socket.userId && session.calleeId !== socket.userId) return;
    io.to(`user:${String(to)}`).emit("callRenegotiate", {
      from: socket.userId,
      signal,
    });
  });

  socket.on("callRenegotiateAnswer", ({ to, signal } = {}) => {
    if (!isValidId(to) || !isValidSignalPayload(signal)) return;
    const pairKey = getCallPairKey(socket.userId, to);
    const session = activeDirectCalls.get(pairKey);
    if (!session || session.state !== "connected") return;
    if (session.callerId !== socket.userId && session.calleeId !== socket.userId) return;
    io.to(`user:${String(to)}`).emit("callRenegotiateAnswer", {
      from: socket.userId,
      signal,
    });
  });

  socket.on("iceCandidate", ({ to, candidate } = {}) => {
    if (!isValidId(to) || !isValidIceCandidate(candidate)) return;
    const pairKey = getCallPairKey(socket.userId, to);
    if (!activeDirectCalls.has(pairKey)) return;
    io.to(`user:${String(to)}`).emit("iceCandidate", { candidate });
  });

  socket.on("endCall", ({ to } = {}) => {
    if (!isValidId(to)) return;
    const pairKey = getCallPairKey(socket.userId, to);
    if (!activeDirectCalls.has(pairKey)) return;
    activeDirectCalls.delete(pairKey);
    io.to(`user:${String(to)}`).emit("callEnded");
    socket.to(`user:${socket.userId}`).emit("callHandledElsewhere", {
      action: "ended",
      peerId: String(to),
    });
  });

  socket.on("rejectCall", ({ to } = {}) => {
    if (!isValidId(to)) return;
    const pairKey = getCallPairKey(socket.userId, to);
    const session = activeDirectCalls.get(pairKey);
    if (!session || (session.calleeId !== socket.userId && session.callerId !== socket.userId)) {
      return;
    }
    activeDirectCalls.delete(pairKey);
    io.to(`user:${String(to)}`).emit("callRejected");
    socket.to(`user:${socket.userId}`).emit("callHandledElsewhere", {
      action: "declined",
      peerId: String(to),
    });
  });

  socket.on("callMediaState", ({ to, isVideoOff, isMuted } = {}) => {
    if (!isValidId(to)) return;
    const pairKey = getCallPairKey(socket.userId, to);
    if (!activeDirectCalls.has(pairKey)) return;
    io.to(`user:${String(to)}`).emit("callMediaState", {
      isVideoOff: Boolean(isVideoOff),
      isMuted: Boolean(isMuted),
    });
  });

  socket.on("markAsSeen", async ({ senderId } = {}) => {
    try {
      const userId = socket.userId;
      if (!userId || !isValidId(senderId)) return;
      const friendsOk = await areUsersMutualFriends(userId, senderId);
      if (!friendsOk) return;
      const canPersist =
        mongoose.connection.readyState === 1 ||
        Message.updateMany !== mongoose.Model.updateMany;
      if (canPersist) {
        try {
          await Message.updateMany(
            { senderId, receiverId: userId, seen: false },
            { seen: true, delivered: true }
          );
        } catch {}
      }
      io.to(`user:${String(senderId)}`).emit("messagesSeen", { seenBy: userId });
    } catch {}
  });

  socket.on("typing", async ({ to, isTyping } = {}) => {
    try {
      const senderId = socket.userId;
      if (!senderId || !isValidId(to)) return;
      const friendsOk = await areUsersMutualFriends(senderId, to);
      if (!friendsOk) return;
      io.to(`user:${String(to)}`).emit("userTyping", {
        userId: senderId,
        isTyping: Boolean(isTyping),
      });
    } catch {}
  });

  // --- Group Chat Messaging Rooms (Membership Verified) ---
  socket.on("joinGroupChat", async ({ groupId } = {}) => {
    try {
      if (!isValidId(groupId)) {
        socket.emit("groupChatError", { message: "Invalid group ID" });
        return;
      }
      const grp = await Group.findById(groupId).select("participants").lean();
      const isMember = Boolean(
        grp?.participants?.some((p) => String(p) === socket.userId)
      );
      if (!isMember) {
        socket.emit("groupChatError", {
          groupId,
          message: "Unauthorized: You are not a member of this group",
        });
        return;
      }
      socket.join(`group-chat-${String(groupId)}`);
    } catch (err) {
      console.error("joinGroupChat error:", err);
    }
  });

  socket.on("leaveGroupChat", ({ groupId } = {}) => {
    if (groupId) {
      socket.leave(`group-chat-${String(groupId)}`);
    }
  });

  // --- Group Call WebRTC Signaling Events (Authenticated Identity + Membership/Invite Authz) ---
  socket.on("joinGroupCall", async ({ roomId, groupId, user, isMuted = false, isVideoOff = false } = {}) => {
    try {
      if (!isValidRoomId(roomId)) {
        socket.emit("groupCallError", { roomId, message: "Invalid group call room." });
        return;
      }
      const joiningUid = socket.userId;

      // 1. Authorization Check: group room OR invited/friend ad-hoc room
      const explicitGroupId =
        groupId ||
        (roomId.startsWith("room-group-") ? roomId.slice("room-group-".length) : null);

      if (explicitGroupId) {
        if (!isValidId(explicitGroupId)) {
          socket.emit("groupCallError", { roomId, message: "Invalid group call room." });
          return;
        }
        const grp = await Group.findById(explicitGroupId).select("participants").lean();
        const isGroupMember = Boolean(
          grp?.participants?.some((p) => String(p) === joiningUid)
        );
        if (!isGroupMember) {
          socket.emit("groupCallError", {
            roomId,
            message: "Unauthorized: Only group members can join this group call.",
          });
          return;
        }
      } else if (groupCallRooms[roomId] || groupCallCreators[roomId]) {
        const isCreator = groupCallCreators[roomId] === joiningUid;
        const isInvited = Boolean(groupCallInvites[roomId]?.has(joiningUid));
        let isFriendOfCreator = false;
        if (!isCreator && !isInvited && groupCallCreators[roomId]) {
          isFriendOfCreator = await areUsersMutualFriends(
            joiningUid,
            groupCallCreators[roomId]
          );
        }
        if (!isCreator && !isInvited && !isFriendOfCreator) {
          socket.emit("groupCallError", {
            roomId,
            message: "Unauthorized: You are not invited to this call room.",
          });
          return;
        }
      } else {
        // Creator opening a brand-new ad-hoc call room
        groupCallCreators[roomId] = joiningUid;
      }

      if (!groupCallRooms[roomId]) {
        groupCallRooms[roomId] = {};
      }

      let verifiedUser = {
        ...(user || {}),
        _id: joiningUid,
      };
      try {
        const dbUser = await User.findById(joiningUid)
          .select("fullName username profilePhoto gender")
          .lean();
        if (dbUser) {
          verifiedUser = {
            _id: String(dbUser._id),
            fullName: dbUser.fullName,
            username: dbUser.username,
            profilePhoto: dbUser.profilePhoto,
            gender: dbUser.gender,
          };
        }
      } catch (dbErr) {
        console.error("joinGroupCall user lookup warning:", dbErr?.message);
      }

      // Remove any stale socket entries for this same user in the room
      for (const existingSid of Object.keys(groupCallRooms[roomId])) {
        const entry = groupCallRooms[roomId][existingSid];
        if (
          existingSid !== socket.id &&
          entry?.user?._id &&
          String(entry.user._id) === joiningUid
        ) {
          delete groupCallRooms[roomId][existingSid];
          socket.to(`group-call-${roomId}`).emit("groupCallPeerLeft", {
            socketId: existingSid,
          });
        }
      }

      groupCallRooms[roomId][socket.id] = {
        user: verifiedUser,
        socketId: socket.id,
        isMuted: Boolean(isMuted),
        isVideoOff: Boolean(isVideoOff),
      };

      socket.join(`group-call-${roomId}`);

      const existingPeers = Object.values(groupCallRooms[roomId]).filter(
        (p) => p.socketId !== socket.id
      );

      socket.emit("groupCallExistingPeers", {
        roomId,
        peers: existingPeers,
      });

      socket.to(`group-call-${roomId}`).emit("groupCallPeerJoined", {
        peer: {
          user: verifiedUser,
          socketId: socket.id,
          isMuted: Boolean(isMuted),
          isVideoOff: Boolean(isVideoOff),
        },
      });
    } catch (err) {
      console.error("joinGroupCall error:", err);
    }
  });

  socket.on("groupCallSignal", ({ toSocketId, signal, isOffer } = {}) => {
    if (
      typeof toSocketId !== "string" ||
      !toSocketId ||
      toSocketId.length > 64 ||
      !isValidSignalPayload(signal)
    ) {
      return;
    }
    // Verify BOTH caller and target belong to the SAME active groupCallRoom
    let sharedEntry = null;
    for (const roomId in groupCallRooms) {
      const room = groupCallRooms[roomId];
      if (room?.[socket.id] && room?.[toSocketId]) {
        sharedEntry = room[socket.id];
        break;
      }
    }
    if (!sharedEntry) return;

    io.to(toSocketId).emit("groupCallSignal", {
      fromSocketId: socket.id,
      signal,
      fromUser: sharedEntry.user,
      isOffer: Boolean(isOffer),
    });
  });

  socket.on("groupCallIceCandidate", ({ toSocketId, candidate } = {}) => {
    if (
      typeof toSocketId !== "string" ||
      !toSocketId ||
      toSocketId.length > 64 ||
      !isValidIceCandidate(candidate)
    ) {
      return;
    }
    // Verify BOTH caller and target belong to the SAME active groupCallRoom
    let inSameRoom = false;
    for (const roomId in groupCallRooms) {
      const room = groupCallRooms[roomId];
      if (room?.[socket.id] && room?.[toSocketId]) {
        inSameRoom = true;
        break;
      }
    }
    if (!inSameRoom) return;

    io.to(toSocketId).emit("groupCallIceCandidate", {
      fromSocketId: socket.id,
      candidate,
    });
  });

  socket.on("groupCallMediaState", ({ roomId, isMuted, isVideoOff } = {}) => {
    if (roomId && groupCallRooms[roomId]?.[socket.id]) {
      groupCallRooms[roomId][socket.id].isMuted = Boolean(isMuted);
      groupCallRooms[roomId][socket.id].isVideoOff = Boolean(isVideoOff);

      socket.to(`group-call-${roomId}`).emit("groupCallPeerMediaChanged", {
        socketId: socket.id,
        isMuted: Boolean(isMuted),
        isVideoOff: Boolean(isVideoOff),
      });
    }
  });

  socket.on("leaveGroupCall", ({ roomId } = {}) => {
    try {
      if (roomId && groupCallRooms[roomId]?.[socket.id]) {
        delete groupCallRooms[roomId][socket.id];
        socket.leave(`group-call-${roomId}`);
        socket.to(`group-call-${roomId}`).emit("groupCallPeerLeft", {
          socketId: socket.id,
        });
        cleanupGroupRoomIfEmpty(roomId);
      }
    } catch (err) {
      console.error("leaveGroupCall error:", err);
    }
  });

  socket.on("inviteToGroupCall", async ({ toUserId, toUserIds = [], roomId, callType, roomTitle, groupId } = {}) => {
    try {
      if (!isValidRoomId(roomId) || !isValidCallType(callType)) return;
      const callerId = socket.userId;

      const callerDoc = await User.findById(callerId)
        .select("fullName username profilePhoto gender friends")
        .lean();
      if (!callerDoc) return;

      const verifiedFromUser = {
        _id: String(callerDoc._id),
        fullName: callerDoc.fullName,
        username: callerDoc.username,
        profilePhoto: callerDoc.profilePhoto,
        gender: callerDoc.gender,
      };

      const explicitGroupId =
        groupId ||
        (roomId.startsWith("room-group-") ? roomId.slice("room-group-".length) : null);

      let groupMemberSet = null;
      let resolvedGroupName = "";
      if (explicitGroupId) {
        if (!isValidId(explicitGroupId)) return;
        const grp = await Group.findById(explicitGroupId).select("participants name").lean();
        if (!grp || !grp.participants?.some((p) => String(p) === callerId)) {
          return; // Non-members cannot invite for a group call
        }
        groupMemberSet = new Set(grp.participants.map((p) => String(p)));
        resolvedGroupName = grp.name || "";
      }

      const payload = {
        roomId,
        fromUser: verifiedFromUser,
        callType: callType || "video",
        roomTitle:
          typeof roomTitle === "string" ? roomTitle.slice(0, 80) : resolvedGroupName || "",
        groupId: explicitGroupId || null,
      };

      const callerFriendSet = new Set((callerDoc.friends || []).map((f) => String(f)));
      const targetIds = new Set();

      if (toUserId && isValidId(toUserId)) {
        const uid = String(toUserId);
        if (callerFriendSet.has(uid) || groupMemberSet?.has(uid)) {
          targetIds.add(uid);
        }
      }
      if (Array.isArray(toUserIds)) {
        toUserIds.forEach((id) => {
          const uid = String(id?._id || id || "");
          if (uid && isValidId(uid) && (callerFriendSet.has(uid) || groupMemberSet?.has(uid))) {
            targetIds.add(uid);
          }
        });
      }
      if (groupMemberSet) {
        groupMemberSet.forEach((uid) => {
          if (uid !== callerId) targetIds.add(uid);
        });
      }

      if (!groupCallCreators[roomId]) {
        groupCallCreators[roomId] = callerId;
      }
      if (!groupCallInvites[roomId]) {
        groupCallInvites[roomId] = new Set();
      }

      targetIds.forEach((uid) => {
        if (!uid || uid === callerId) return;
        groupCallInvites[roomId].add(uid);
        io.to(`user:${uid}`).emit("incomingGroupCallInvite", payload);
      });
    } catch (err) {
      console.error("inviteToGroupCall error:", err);
    }
  });

  socket.on("cancelGroupCall", async ({ roomId, groupId, participantIds = [] } = {}) => {
    try {
      if (!roomId || typeof roomId !== "string") return;
      const callerId = socket.userId;

      const explicitGroupId =
        groupId ||
        (roomId.startsWith("room-group-") ? roomId.slice("room-group-".length) : null);

      const isCreator = groupCallCreators[roomId] === callerId;
      const isInCallRoom = Boolean(groupCallRooms[roomId]?.[socket.id]);
      let isGroupMember = false;
      const targetIds = new Set();

      if (explicitGroupId && isValidId(explicitGroupId)) {
        const grp = await Group.findById(explicitGroupId).select("participants").lean();
        isGroupMember = Boolean(grp?.participants?.some((p) => String(p) === callerId));
        if (isGroupMember) {
          (grp?.participants || []).forEach((pid) => targetIds.add(String(pid?._id || pid)));
        }
      }

      if (!isCreator && !isInCallRoom && !isGroupMember) return;

      for (const id of participantIds || []) {
        const uid = String(id?._id || id || "");
        if (uid && (groupCallInvites[roomId]?.has(uid) || targetIds.has(uid))) {
          targetIds.add(uid);
        }
      }
      if (groupCallInvites[roomId]) {
        groupCallInvites[roomId].forEach((uid) => targetIds.add(uid));
      }

      targetIds.forEach((uid) => {
        if (uid && uid !== callerId) {
          io.to(`user:${uid}`).emit("groupCallInviteCancelled", { roomId });
        }
      });

      if (isCreator && (!groupCallRooms[roomId] || Object.keys(groupCallRooms[roomId]).length === 0)) {
        delete groupCallCreators[roomId];
        delete groupCallInvites[roomId];
      }
    } catch (err) {}
  });

  socket.on("disconnect", async () => {
    logger.info("socket.disconnected", { socketId: socket.id, userId });
    if (userId) {
      const socketsSet = userSocketsMap.get(userId);
      const noRemainingTabs = !socketsSet || socketsSet.size <= 1;

      // Terminate any 1-on-1 call anchored to THIS disconnecting socket (e.g. tab refresh/close) or when last tab disconnects
      for (const [pairKey, session] of activeDirectCalls.entries()) {
        const isActiveSocket =
          session.callerSocketId === socket.id ||
          (session.state === "connected" && session.calleeSocketId === socket.id);
        const isLastTabParticipant =
          noRemainingTabs && (session.callerId === userId || session.calleeId === userId);
        if (isActiveSocket || isLastTabParticipant) {
          const peerId = session.callerId === userId ? session.calleeId : session.callerId;
          activeDirectCalls.delete(pairKey);
          io.to(`user:${peerId}`).emit("callEnded");
        }
      }

      if (socketsSet) {
        socketsSet.delete(socket.id);
        if (socketsSet.size === 0) {
          userSocketsMap.delete(userId);
          delete userSocketMap[userId];
          userStatusMap.delete(userId);

          try {
            const relatedIds = await getRelatedUserIds(userId, { allowCache: true });
            const relatedRooms = relatedIds.map((id) => `user:${id}`);
            io.to(relatedRooms).emit("userStatusChanged", {
              userId,
              userStatus: "Offline",
            });
            for (const relId of relatedIds) {
              if (relId !== userId && userSocketsMap.has(relId)) {
                emitScopedOnlineToUser(relId, { allowCache: true });
              }
            }
          } catch {}
        } else {
          const remainingIds = Array.from(socketsSet);
          userSocketMap[userId] = remainingIds[remainingIds.length - 1];
        }
      }
    }

    // Clean up any group call rooms this socket was in
    for (const roomId in groupCallRooms) {
      if (groupCallRooms[roomId]?.[socket.id]) {
        delete groupCallRooms[roomId][socket.id];
        if (Object.keys(groupCallRooms[roomId]).length === 0) {
          cleanupGroupRoomIfEmpty(roomId);
        } else {
          io.to(`group-call-${roomId}`).emit("groupCallPeerLeft", {
            socketId: socket.id,
          });
        }
      }
    }
  });

  // Emit initial scoped presence updates asynchronously after handlers are attached
  (async () => {
    try {
      const relatedIds = await getRelatedUserIds(userId, { allowCache: true });
      const relatedRooms = relatedIds.map((id) => `user:${id}`);
      const scopedOnline = relatedIds.filter((id) => Boolean(userSocketMap[id]));
      const scopedStatuses = {};
      for (const id of relatedIds) {
        const st = userStatusMap.get(id);
        if (st) scopedStatuses[id] = st;
      }
      socket.emit("getOnlineUsers", scopedOnline);
      socket.emit("getUserStatuses", scopedStatuses);
      io.to(relatedRooms).emit("userStatusChanged", {
        userId,
        userStatus: userStatusMap.get(userId) || "Online",
      });
      for (const relId of relatedIds) {
        if (relId !== userId && userSocketsMap.has(relId)) {
          emitScopedOnlineToUser(relId, { allowCache: true });
        }
      }

      // Mark queued offline direct messages to this user as delivered and notify senders
      const canQueryUndelivered =
        mongoose.connection.readyState === 1 &&
        typeof Message.find === "function" &&
        typeof Message.updateMany === "function";
      if (canQueryUndelivered) {
        const undelivered = await Message.find({
          receiverId: userId,
          delivered: false,
        })
          .select("_id senderId")
          .limit(200)
          .lean();
        if (Array.isArray(undelivered) && undelivered.length > 0) {
          const msgIds = undelivered.map((m) => m._id);
          await Message.updateMany(
            { _id: { $in: msgIds }, receiverId: userId, delivered: false },
            { $set: { delivered: true } }
          );
          const bySender = new Map();
          for (const m of undelivered) {
            const sId = String(m.senderId?._id || m.senderId || "");
            if (!sId) continue;
            if (!bySender.has(sId)) bySender.set(sId, []);
            bySender.get(sId).push(String(m._id));
          }
          for (const [sId, messageIds] of bySender.entries()) {
            io.to(`user:${sId}`).emit("messagesDelivered", {
              deliveredTo: userId,
              messageIds,
            });
          }
        }
      }
    } catch {}
  })();
});

export { app, io, server };