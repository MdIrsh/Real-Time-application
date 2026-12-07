import mongoose from "mongoose";
import { Conversation } from "../models/conversationMode.js";
import { Message } from "../models/messageModel.js";
import { User } from "../models/userModel.js";
import { Group } from "../models/groupModel.js";
import { getReceiverSocketId, io } from "../socket/socket.js";
import { setNoStoreHeaders } from "../utils/authTokens.js";

const isValidObjectId = (id) => mongoose.Types.ObjectId.isValid(String(id || ""));

const buildPairKey = (idA, idB) => [String(idA), String(idB)].sort().join(":");

const sanitizeReplyTo = (replyTo) => {
  if (!replyTo || typeof replyTo !== "object" || Array.isArray(replyTo)) return null;
  const sanitized = {};
  if (replyTo._id !== undefined) sanitized._id = String(replyTo._id).slice(0, 64);
  if (replyTo.senderId !== undefined) sanitized.senderId = String(replyTo.senderId).slice(0, 64);
  if (typeof replyTo.senderName === "string") sanitized.senderName = replyTo.senderName.slice(0, 120);
  if (typeof replyTo.message === "string") sanitized.message = replyTo.message.slice(0, 500);
  if (typeof replyTo.image === "string") sanitized.image = replyTo.image.slice(0, 2048);
  if (typeof replyTo.audio === "boolean") sanitized.audio = replyTo.audio;
  if (replyTo.file && typeof replyTo.file === "object" && typeof replyTo.file.name === "string") {
    sanitized.file = { name: replyTo.file.name.slice(0, 255) };
  }
  return Object.keys(sanitized).length > 0 ? sanitized : null;
};

const isMutualFriend = (userA, idA, userB, idB) => {
  const aHasB = Boolean(userA?.friends?.some((fId) => String(fId) === String(idB)));
  const bHasA = Boolean(userB?.friends?.some((fId) => String(fId) === String(idA)));
  return aHasB && bHasA;
};

export const sendMessage = async (req, res) => {
  try {
    const senderId = req.id;
    const receiverId = req.params.id;
    const { message, image, audio, audioDuration, file, poll, replyTo, clientMessageId } = req.body;

    if (!isValidObjectId(receiverId)) {
      return res.status(400).json({ message: "Invalid recipient ID" });
    }

    if (!message && !image && !audio && !file?.url && !poll?.question) {
      return res.status(400).json({ message: "Message content cannot be empty" });
    }

    const [sender, receiver] = await Promise.all([
      User.findById(senderId).select("fullName username profilePhoto friends").lean(),
      User.findById(receiverId).select("friends").lean(),
    ]);

    if (!sender) {
      return res.status(404).json({ message: "Sender not found" });
    }
    if (!receiver) {
      return res.status(404).json({ message: "Recipient not found" });
    }

    // Strict friendship lock (no message-prefix bypasses)
    if (!isMutualFriend(sender, senderId, receiver, receiverId)) {
      return res.status(403).json({
        message: "You can only send messages to accepted friends.",
        locked: true,
      });
    }

    const normalizedClientMsgId =
      typeof clientMessageId === "string" && clientMessageId.trim()
        ? clientMessageId.trim().slice(0, 64)
        : null;

    if (normalizedClientMsgId) {
      const existingMsg = await Message.findOne({
        senderId,
        clientMessageId: normalizedClientMsgId,
      });
      if (existingMsg) {
        return res.status(200).json({
          newMessage: existingMsg,
          deduplicated: true,
        });
      }
    }

    const receiverSocketId = getReceiverSocketId(receiverId);
    const isReceiverOnline = !!receiverSocketId;

    let newMessage;
    try {
      newMessage = await Message.create({
        senderId,
        receiverId,
        message: message || (audio ? "🎤 Voice message" : file?.name ? `📎 ${file.name}` : poll?.question ? `📊 ${poll.question}` : ""),
        image: image || null,
        audio: audio || null,
        audioDuration: Number(audioDuration) || 0,
        file: file || undefined,
        poll: poll || undefined,
        delivered: isReceiverOnline, // delivered if receiver is online
        seen: false, // only marked true once receiver views the chat
        replyTo: sanitizeReplyTo(replyTo),
        clientMessageId: normalizedClientMsgId,
      });
    } catch (createErr) {
      if (createErr?.code === 11000 && normalizedClientMsgId) {
        const existingMsg = await Message.findOne({
          senderId,
          clientMessageId: normalizedClientMsgId,
        });
        if (existingMsg) {
          return res.status(200).json({
            newMessage: existingMsg,
            deduplicated: true,
          });
        }
      }
      throw createErr;
    }

    // Atomically link message to single conversation pair before responding
    const pairKey = buildPairKey(senderId, receiverId);
    try {
      await Conversation.findOneAndUpdate(
        {
          $or: [
            { pairKey },
            { participants: { $all: [senderId, receiverId], $size: 2 } },
          ],
        },
        {
          $setOnInsert: { participants: [senderId, receiverId] },
          $set: { pairKey },
          $push: { messages: { $each: [newMessage._id], $slice: -200 } },
        },
        { upsert: true, new: true }
      );
    } catch (convErr) {
      if (convErr?.code === 11000) {
        await Conversation.findOneAndUpdate(
          { pairKey },
          { $push: { messages: { $each: [newMessage._id], $slice: -200 } } }
        );
      } else {
        throw convErr;
      }
    }

    // 1. Emit Socket.IO event IMMEDIATELY to all recipient tabs (<15ms delivery)
    const { friends: _senderFriends, ...senderProfile } = sender;
    const messagePayload = {
      ...newMessage.toObject(),
      sender: senderProfile,
    };
    io.to(`user:${String(receiverId)}`).emit("newMessage", messagePayload);

    // 2. Respond to sender with created message
    return res.status(201).json({
      newMessage,
    });
  } catch (error) {
    console.error("sendMessage error:", error);
    if (!res.headersSent) {
      return res.status(500).json({ message: "Internal server error" });
    }
  }
};

export const getMessage = async (req, res) => {
  try {
    const receiverId = req.params.id; // user whose chat is opened
    const senderId = req.id; // me

    if (!isValidObjectId(receiverId)) {
      return res.status(400).json({ message: "Invalid user ID" });
    }

    // Check friendship: cannot view messages of non-friends
    const [currentUser, otherUser] = await Promise.all([
      User.findById(senderId).select("friends").lean(),
      User.findById(receiverId).select("friends").lean(),
    ]);

    if (!otherUser) {
      return res.status(404).json({ message: "User not found" });
    }

    if (!isMutualFriend(currentUser, senderId, otherUser, receiverId)) {
      return res.status(403).json({
        message: "You can only view messages with accepted friends.",
        locked: true,
      });
    }

    // Mark previous unread messages from this user as delivered & seen (Blue Tick)
    const seenResult = await Message.updateMany(
      { senderId: receiverId, receiverId: senderId, seen: false },
      { seen: true, delivered: true }
    );

    // Notify all tabs of the sender only when unread messages actually transitioned
    if (seenResult?.modifiedCount > 0) {
      io.to(`user:${String(receiverId)}`).emit("messagesSeen", { seenBy: senderId });
    }

    const rawLimit = Number.parseInt(req.query.limit, 10);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 50;
    const before = typeof req.query.before === "string" ? req.query.before.trim() : "";

    const cursorCondition = {};
    if (before) {
      if (isValidObjectId(before)) {
        cursorCondition._id = { $lt: before };
      } else {
        const beforeDate = new Date(before);
        if (Number.isNaN(beforeDate.getTime())) {
          return res.status(400).json({ message: "Invalid pagination cursor" });
        }
        cursorCondition.createdAt = { $lt: beforeDate };
      }
    }

    // Two indexed branch top-K queries avoid $or blocking reverse index-order scans on large chats
    const [sentBranch, receivedBranch] = await Promise.all([
      Message.find({ senderId, receiverId, deletedFor: { $ne: senderId }, ...cursorCondition })
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit + 1)
        .populate("reactions.user", "fullName username profilePhoto")
        .lean(),
      Message.find({ senderId: receiverId, receiverId: senderId, deletedFor: { $ne: senderId }, ...cursorCondition })
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit + 1)
        .populate("reactions.user", "fullName username profilePhoto")
        .lean(),
    ]);

    const rows = [...sentBranch, ...receivedBranch]
      .sort((a, b) => {
        const tA = new Date(a.createdAt || 0).getTime();
        const tB = new Date(b.createdAt || 0).getTime();
        if (tB !== tA) return tB - tA;
        return String(b._id).localeCompare(String(a._id));
      })
      .slice(0, limit + 1);

    const hasMore = rows.length > limit;
    const pageRows = (hasMore ? rows.slice(0, limit) : rows).reverse();
    const oldest = pageRows[0];
    const nextCursor =
      hasMore && oldest
        ? oldest.createdAt
          ? new Date(oldest.createdAt).toISOString()
          : String(oldest._id)
        : null;

    setNoStoreHeaders(res);
    res.setHeader("X-Has-More", String(hasMore));
    if (nextCursor) {
      res.setHeader("X-Next-Cursor", nextCursor);
    }

    if (req.query.paginated === "true") {
      return res.status(200).json({
        messages: pageRows,
        pagination: { limit, hasMore, nextCursor },
      });
    }

    return res.status(200).json(pageRows);
  } catch (error) {
    console.error("getMessage error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const markAsSeen = async (req, res) => {
  try {
    const senderId = req.params.id; // who sent the messages
    const receiverId = req.id; // current user who read them

    if (!isValidObjectId(senderId)) {
      return res.status(400).json({ message: "Invalid sender ID" });
    }

    const [receiver, sender] = await Promise.all([
      User.findById(receiverId).select("friends").lean(),
      User.findById(senderId).select("friends").lean(),
    ]);

    if (!sender) {
      return res.status(404).json({ message: "User not found" });
    }

    if (!isMutualFriend(receiver, receiverId, sender, senderId)) {
      return res.status(403).json({
        message: "Not authorized to update read status for this user.",
      });
    }

    await Message.updateMany(
      { senderId, receiverId, seen: false },
      { seen: true, delivered: true }
    );

    io.to(`user:${String(senderId)}`).emit("messagesSeen", { seenBy: receiverId });

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error("markAsSeen error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const authorizeAndGetTargetRooms = async (msg, userId) => {
  if (msg.groupId) {
    const group = await Group.findById(msg.groupId).select("participants").lean();
    if (!group) {
      return { authorized: false, status: 404, message: "Group not found", rooms: [] };
    }
    const isMember = group.participants?.some((p) => String(p) === String(userId));
    if (!isMember) {
      return {
        authorized: false,
        status: 403,
        message: "You are not a member of this group",
        rooms: [],
      };
    }
    const rooms = [
      `group-chat-${String(msg.groupId)}`,
      ...group.participants.map((p) => `user:${String(p)}`),
    ];
    return { authorized: true, rooms };
  }

  const isParticipant =
    String(msg.senderId) === String(userId) ||
    String(msg.receiverId) === String(userId);
  if (!isParticipant) {
    return {
      authorized: false,
      status: 403,
      message: "You are not authorized to interact with this message",
      rooms: [],
    };
  }

  const [sender, receiver] = await Promise.all([
    User.findById(msg.senderId).select("friends").lean(),
    User.findById(msg.receiverId).select("friends").lean(),
  ]);
  if (!isMutualFriend(sender, msg.senderId, receiver, msg.receiverId)) {
    return {
      authorized: false,
      status: 403,
      message: "You can only interact with accepted friends' messages",
      rooms: [],
    };
  }

  return {
    authorized: true,
    rooms: [`user:${String(msg.senderId)}`, `user:${String(msg.receiverId)}`],
  };
};

// Toggle or set emoji reaction on any 1-on-1 or Group message (authorized & scoped)
export const reactToMessage = async (req, res) => {
  try {
    const userId = req.id;
    const { messageId } = req.params;
    const { emoji = "👍" } = req.body;

    if (!isValidObjectId(messageId)) {
      return res.status(400).json({ message: "Invalid message ID", success: false });
    }

    const msg = await Message.findById(messageId);
    if (!msg) {
      return res.status(404).json({ message: "Message not found", success: false });
    }

    const authz = await authorizeAndGetTargetRooms(msg, userId);
    if (!authz.authorized) {
      return res.status(authz.status).json({ message: authz.message, success: false });
    }

    if (!msg.reactions) msg.reactions = [];
    const existingIndex = msg.reactions.findIndex(
      (r) => String(r.user?._id || r.user || "") === String(userId)
    );

    if (existingIndex !== -1) {
      if (msg.reactions[existingIndex].emoji === emoji) {
        // Toggle off if clicking same emoji again
        msg.reactions.splice(existingIndex, 1);
      } else {
        msg.reactions[existingIndex].emoji = emoji;
      }
    } else {
      msg.reactions.push({ user: userId, emoji });
    }

    await msg.save();

    const populatedMsg = await Message.findById(messageId).populate(
      "reactions.user",
      "fullName username profilePhoto"
    );

    io.to(authz.rooms).emit("messageReacted", {
      messageId: msg._id,
      groupId: msg.groupId || null,
      senderId: msg.senderId,
      receiverId: msg.receiverId,
      reactions: populatedMsg?.reactions || [],
    });

    return res.status(200).json({
      success: true,
      reactions: populatedMsg?.reactions || [],
    });
  } catch (error) {
    console.error("reactToMessage error:", error);
    return res.status(500).json({ message: "Failed to react to message", success: false });
  }
};

// Vote or switch vote on a Group/Direct Poll message (authorized & scoped)
export const voteOnPoll = async (req, res) => {
  try {
    const userId = req.id;
    const { messageId } = req.params;
    const { optionIndex } = req.body;

    if (!isValidObjectId(messageId)) {
      return res.status(400).json({ message: "Invalid message ID", success: false });
    }

    const msg = await Message.findById(messageId);
    if (!msg || !msg.poll || !Array.isArray(msg.poll.options)) {
      return res.status(404).json({ message: "Poll not found", success: false });
    }

    const authz = await authorizeAndGetTargetRooms(msg, userId);
    if (!authz.authorized) {
      return res.status(authz.status).json({ message: authz.message, success: false });
    }

    if (
      typeof optionIndex !== "number" ||
      !Number.isInteger(optionIndex) ||
      optionIndex < 0 ||
      optionIndex >= msg.poll.options.length
    ) {
      return res.status(400).json({ message: "Invalid option", success: false });
    }

    // Single-choice poll: remove user's previous vote from all options, then add to selected option
    const alreadyVotedThisOption = msg.poll.options[optionIndex].votes?.some(
      (v) => String(v) === String(userId)
    );

    msg.poll.options.forEach((opt) => {
      opt.votes = (opt.votes || []).filter((v) => String(v) !== String(userId));
    });

    if (!alreadyVotedThisOption) {
      msg.poll.options[optionIndex].votes.push(userId);
    }

    await msg.save();

    io.to(authz.rooms).emit("pollUpdated", {
      messageId: msg._id,
      groupId: msg.groupId || null,
      poll: msg.poll,
    });

    return res.status(200).json({
      success: true,
      poll: msg.poll,
    });
  } catch (error) {
    console.error("voteOnPoll error:", error);
    return res.status(500).json({ message: "Failed to vote on poll", success: false });
  }
};

// Edit message text (strictly sender-only)
export const editMessage = async (req, res) => {
  try {
    const userId = req.id;
    const { messageId } = req.params;
    const nextText = typeof req.body?.message === "string" ? req.body.message.trim() : "";

    if (!isValidObjectId(messageId)) {
      return res.status(400).json({ message: "Invalid message ID", success: false });
    }
    if (!nextText) {
      return res.status(400).json({ message: "Message text cannot be empty", success: false });
    }

    const msg = await Message.findById(messageId);
    if (!msg) {
      return res.status(404).json({ message: "Message not found", success: false });
    }

    if (String(msg.senderId?._id || msg.senderId) !== String(userId)) {
      return res.status(403).json({
        message: "You can only edit your own messages",
        success: false,
      });
    }

    if (msg.deletedAt) {
      return res.status(400).json({
        message: "Cannot edit a deleted message",
        success: false,
      });
    }

    const authz = await authorizeAndGetTargetRooms(msg, userId);
    if (!authz.authorized) {
      return res.status(authz.status).json({ message: authz.message, success: false });
    }

    msg.message = nextText;
    msg.editedAt = new Date();
    await msg.save();

    io.to(authz.rooms).emit("messageEdited", {
      messageId: msg._id,
      groupId: msg.groupId || null,
      senderId: msg.senderId,
      receiverId: msg.receiverId,
      message: msg.message,
      editedAt: msg.editedAt,
    });

    return res.status(200).json({
      success: true,
      message: msg,
    });
  } catch (error) {
    console.error("editMessage error:", error);
    return res.status(500).json({ message: "Failed to edit message", success: false });
  }
};

// Delete message ("me" for any authorized participant, OR "everyone" for sender / group admin only)
export const deleteMessage = async (req, res) => {
  try {
    const userId = req.id;
    const { messageId } = req.params;
    const scope = req.body?.scope || req.query?.scope || "everyone";

    if (!isValidObjectId(messageId)) {
      return res.status(400).json({ message: "Invalid message ID", success: false });
    }

    const msg = await Message.findById(messageId);
    if (!msg) {
      return res.status(404).json({ message: "Message not found", success: false });
    }

    const authz = await authorizeAndGetTargetRooms(msg, userId);
    if (!authz.authorized) {
      return res.status(authz.status).json({ message: authz.message, success: false });
    }

    if (scope === "me") {
      await Message.updateOne(
        { _id: messageId },
        { $addToSet: { deletedFor: userId } }
      );
      io.to(`user:${String(userId)}`).emit("messageDeletedForMe", {
        messageId: msg._id,
        groupId: msg.groupId || null,
      });
      return res.status(200).json({
        success: true,
        scope: "me",
        messageId: msg._id,
      });
    }

    const isSender = String(msg.senderId?._id || msg.senderId) === String(userId);
    let isGroupAdmin = false;
    if (msg.groupId && !isSender) {
      const grp = await Group.findById(msg.groupId).select("admin").lean();
      isGroupAdmin = Boolean(grp && String(grp.admin) === String(userId));
    }

    if (!isSender && !isGroupAdmin) {
      return res.status(403).json({
        message: "You do not have permission to delete this message",
        success: false,
      });
    }

    if (!msg.deletedAt) {
      msg.message = "This message was deleted";
      msg.image = null;
      msg.audio = null;
      msg.audioDuration = 0;
      msg.file = undefined;
      msg.poll = undefined;
      msg.deletedAt = new Date();
      await msg.save();

      if (msg.groupId) {
        const clearedPin = await Group.findOneAndUpdate(
          { _id: msg.groupId, "pinnedMessage.messageId": msg._id },
          { $set: { pinnedMessage: { messageId: null, text: "", senderName: "" } } },
          { new: true }
        );
        if (clearedPin) {
          io.to(authz.rooms).emit("groupPinnedUpdated", {
            groupId: msg.groupId,
            pinnedMessage: clearedPin.pinnedMessage,
          });
        }
      }

      io.to(authz.rooms).emit("messageDeleted", {
        messageId: msg._id,
        groupId: msg.groupId || null,
        senderId: msg.senderId,
        receiverId: msg.receiverId,
        message: msg.message,
        deletedAt: msg.deletedAt,
      });
    }

    return res.status(200).json({
      success: true,
      message: msg,
    });
  } catch (error) {
    console.error("deleteMessage error:", error);
    return res.status(500).json({ message: "Failed to delete message", success: false });
  }
};