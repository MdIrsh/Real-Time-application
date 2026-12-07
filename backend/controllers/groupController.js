import mongoose from "mongoose";
import { Group } from "../models/groupModel.js";
import { Message } from "../models/messageModel.js";
import { User } from "../models/userModel.js";
import { io, invalidateRelatedPeersCache } from "../socket/socket.js";
import { setNoStoreHeaders } from "../utils/authTokens.js";

const isValidObjectId = (id) => mongoose.Types.ObjectId.isValid(String(id || ""));

const sanitizeGroupReplyTo = (replyTo) => {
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

const getGroupTargetRooms = (groupId, participants = []) => {
  const rooms = new Set([`group-chat-${String(groupId)}`]);
  for (const pId of participants || []) {
    if (pId) rooms.add(`user:${String(pId._id || pId)}`);
  }
  return Array.from(rooms);
};

// 1. Create a new Group Chat
export const createGroup = async (req, res) => {
  try {
    const creatorId = req.id;
    const { name, description = "", participants = [], groupAvatar = "", category = "General" } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ message: "Group name is required", success: false });
    }

    if (!Array.isArray(participants)) {
      return res.status(400).json({ message: "Participants must be an array", success: false });
    }

    const rawInvites = Array.from(
      new Set(
        participants
          .map((p) => String(p?._id || p || "").trim())
          .filter((id) => id && id !== String(creatorId))
      )
    );

    for (const pid of rawInvites) {
      if (!isValidObjectId(pid)) {
        return res.status(400).json({ message: "Invalid participant ID", success: false });
      }
    }

    if (rawInvites.length === 0) {
      return res.status(400).json({
        message: "Please select at least 1 friend to form a group",
        success: false,
      });
    }

    const creator = await User.findById(creatorId).select("friends").lean();
    if (!creator) {
      return res.status(404).json({ message: "Creator not found", success: false });
    }

    const creatorFriendIds = new Set((creator.friends || []).map((f) => String(f)));
    const validTargets = await User.find({ _id: { $in: rawInvites } }).select("_id friends").lean();
    if (validTargets.length !== rawInvites.length) {
      return res.status(404).json({ message: "One or more invited users do not exist", success: false });
    }

    const unauthorizedTarget = validTargets.find(
      (u) =>
        !creatorFriendIds.has(String(u._id)) ||
        !(u.friends || []).some((f) => String(f) === String(creatorId))
    );
    if (unauthorizedTarget) {
      return res.status(403).json({
        message: "You can only add accepted friends to a new group",
        success: false,
      });
    }

    // Ensure creator is in participants list
    const memberIds = [String(creatorId), ...rawInvites];

    const defaultAvatar =
      groupAvatar ||
      `https://api.dicebear.com/10.x/identicon/svg?seed=${encodeURIComponent(
        name.trim()
      )}`;

    const validCategories = ["General", "Work", "Team"];
    const finalCategory = validCategories.includes(category) ? category : "General";

    const newGroup = await Group.create({
      name: name.trim(),
      description: description.trim(),
      groupAvatar: defaultAvatar,
      category: finalCategory,
      admin: creatorId,
      participants: memberIds,
      messages: [],
      lastMessage: {
        text: "Group created 🎉",
        senderName: "System",
        time: new Date(),
      },
    });

    const populatedGroup = await Group.findById(newGroup._id)
      .select("-messages")
      .populate("participants", "fullName username profilePhoto gender")
      .populate("admin", "fullName username profilePhoto")
      .lean();

    // Notify all participants across all connected tabs
    invalidateRelatedPeersCache(memberIds);
    const targetRooms = memberIds.map((mId) => `user:${String(mId)}`);
    io.to(targetRooms).emit("newGroupCreated", populatedGroup);

    return res.status(201).json({
      success: true,
      message: "Group created successfully!",
      group: populatedGroup,
    });
  } catch (error) {
    console.error("createGroup error:", error);
    return res.status(500).json({
      message: "Failed to create group",
      success: false,
    });
  }
};

// 2. Get all Groups the current user belongs to
export const getMyGroups = async (req, res) => {
  try {
    const userId = req.id;
    const groups = await Group.find({ participants: userId })
      .select("-messages")
      .populate("participants", "fullName username profilePhoto gender")
      .populate("admin", "fullName username profilePhoto")
      .sort({ updatedAt: -1 })
      .lean();

    return res.status(200).json({
      success: true,
      groups: groups || [],
    });
  } catch (error) {
    console.error("getMyGroups error:", error);
    return res.status(500).json({
      message: "Failed to fetch groups",
      success: false,
    });
  }
};

// 3. Get message history of a specific Group
export const getGroupMessages = async (req, res) => {
  try {
    const userId = req.id;
    const { groupId } = req.params;

    if (!isValidObjectId(groupId)) {
      return res.status(400).json({ message: "Invalid group ID", success: false });
    }

    const group = await Group.findById(groupId).select("participants").lean();
    if (!group) {
      return res.status(404).json({ message: "Group not found", success: false });
    }

    const isMember = group.participants.some(
      (pId) => pId.toString() === userId.toString()
    );
    if (!isMember) {
      return res.status(403).json({
        message: "You are not a member of this group",
        success: false,
      });
    }

    const rawLimit = Number.parseInt(req.query.limit, 10);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 50;
    const before = typeof req.query.before === "string" ? req.query.before.trim() : "";

    const filter = { groupId, deletedFor: { $ne: userId } };
    if (before) {
      if (isValidObjectId(before)) {
        filter._id = { $lt: before };
      } else {
        const beforeDate = new Date(before);
        if (Number.isNaN(beforeDate.getTime())) {
          return res.status(400).json({ message: "Invalid pagination cursor", success: false });
        }
        filter.createdAt = { $lt: beforeDate };
      }
    }

    const rows = await Message.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .populate("senderId", "fullName username profilePhoto gender")
      .populate("reactions.user", "fullName username profilePhoto")
      .lean();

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
    return res.status(200).json({
      success: true,
      messages: pageRows,
      pagination: { limit, hasMore, nextCursor },
    });
  } catch (error) {
    console.error("getGroupMessages error:", error);
    return res.status(500).json({
      message: "Failed to fetch group messages",
      success: false,
    });
  }
};

// 4. Send a message to a Group
export const sendGroupMessage = async (req, res) => {
  try {
    const senderId = req.id;
    const { groupId } = req.params;
    const { message, image, audio, audioDuration, file, poll, replyTo, clientMessageId } = req.body;

    if (!isValidObjectId(groupId)) {
      return res.status(400).json({ message: "Invalid group ID", success: false });
    }

    if (!message && !image && !audio && !file?.url && !poll?.question) {
      return res.status(400).json({ message: "Message content cannot be empty", success: false });
    }

    const [group, sender] = await Promise.all([
      Group.findById(groupId).select("participants").lean(),
      User.findById(senderId).select("fullName username profilePhoto gender").lean(),
    ]);
    if (!group) {
      return res.status(404).json({ message: "Group not found", success: false });
    }

    const isMember = group.participants.some(
      (pId) => pId.toString() === senderId.toString()
    );
    if (!isMember) {
      return res.status(403).json({
        message: "You are not a member of this group",
        success: false,
      });
    }

    const normalizedClientMsgId =
      typeof clientMessageId === "string" && clientMessageId.trim()
        ? clientMessageId.trim().slice(0, 64)
        : null;

    if (normalizedClientMsgId) {
      const existing = await Message.findOne({
        senderId,
        clientMessageId: normalizedClientMsgId,
      })
        .populate("senderId", "fullName username profilePhoto gender")
        .populate("reactions.user", "fullName username profilePhoto")
        .lean();
      if (existing) {
        return res.status(200).json({
          success: true,
          message: existing,
          deduplicated: true,
        });
      }
    }

    let newMessage;
    try {
      newMessage = await Message.create({
        senderId,
        groupId,
        message: message || (file?.name ? `📎 ${file.name}` : poll?.question ? `📊 ${poll.question}` : ""),
        image: image || null,
        audio: audio || null,
        audioDuration: audioDuration || 0,
        file: file || undefined,
        poll: poll || undefined,
        isSystem: false,
        delivered: true,
        seen: false,
        replyTo: sanitizeGroupReplyTo(replyTo),
        clientMessageId: normalizedClientMsgId,
      });
    } catch (createErr) {
      if (createErr?.code === 11000 && normalizedClientMsgId) {
        const existing = await Message.findOne({
          senderId,
          clientMessageId: normalizedClientMsgId,
        })
          .populate("senderId", "fullName username profilePhoto gender")
          .populate("reactions.user", "fullName username profilePhoto")
          .lean();
        if (existing) {
          return res.status(200).json({
            success: true,
            message: existing,
            deduplicated: true,
          });
        }
      }
      throw createErr;
    }

    // Construct populated payload directly to avoid redundant DB round-trip per sent message
    const populatedMessage = {
      ...newMessage.toObject(),
      senderId: sender
        ? {
            _id: sender._id,
            fullName: sender.fullName,
            username: sender.username,
            profilePhoto: sender.profilePhoto,
            gender: sender.gender,
          }
        : senderId,
      reactions: [],
    };

    // Update group's bounded message tail & lastMessage atomically
    let previewText = message || "";
    if (image) previewText = "📷 Photo";
    if (audio) previewText = "🎤 Voice message";
    if (file?.name) previewText = `📄 ${file.name}`;
    if (poll?.question) previewText = `📊 Poll: ${poll.question}`;

    await Group.updateOne(
      { _id: groupId },
      {
        $push: { messages: { $each: [newMessage._id], $slice: -200 } },
        $set: {
          lastMessage: {
            text: previewText,
            senderName: sender?.fullName || "User",
            senderId,
            time: new Date(),
          },
        },
      }
    );

    // Scoped broadcast to group participants & group room only (Socket.IO deduplicates across rooms)
    const targetRooms = getGroupTargetRooms(groupId, group.participants);
    io.to(targetRooms).emit("newGroupMessage", {
      groupId,
      message: populatedMessage,
    });

    return res.status(201).json({
      success: true,
      message: populatedMessage,
    });
  } catch (error) {
    console.error("sendGroupMessage error:", error);
    return res.status(500).json({
      message: "Failed to send group message",
      success: false,
    });
  }
};

// 5. Add members to an existing group (Admin Only)
export const addGroupMembers = async (req, res) => {
  try {
    const userId = req.id;
    const { groupId } = req.params;
    const { memberIds = [] } = req.body;

    if (!isValidObjectId(groupId)) {
      return res.status(400).json({ message: "Invalid group ID", success: false });
    }

    if (!Array.isArray(memberIds) || memberIds.length === 0) {
      return res.status(400).json({ message: "Please select at least 1 member to add", success: false });
    }

    const group = await Group.findById(groupId).select("-messages");
    if (!group) {
      return res.status(404).json({ message: "Group not found", success: false });
    }

    if (String(group.admin) !== String(userId)) {
      return res.status(403).json({
        message: "Only the group admin can add members",
        success: false,
      });
    }

    const normalizedIds = Array.from(
      new Set(memberIds.map((m) => String(m?._id || m || "").trim()).filter(Boolean))
    );
    for (const mId of normalizedIds) {
      if (!isValidObjectId(mId)) {
        return res.status(400).json({ message: "Invalid member ID", success: false });
      }
    }

    const adminUser = await User.findById(userId).select("friends").lean();
    const adminFriendIds = new Set((adminUser?.friends || []).map((f) => String(f)));
    const candidateUsers = await User.find({ _id: { $in: normalizedIds } })
      .select("_id friends")
      .lean();

    if (candidateUsers.length !== normalizedIds.length) {
      return res.status(404).json({ message: "One or more selected users not found", success: false });
    }

    const nonFriend = candidateUsers.find(
      (u) =>
        !adminFriendIds.has(String(u._id)) ||
        !(u.friends || []).some((f) => String(f) === String(userId))
    );
    if (nonFriend) {
      return res.status(403).json({
        message: "Only accepted friends can be added to the group",
        success: false,
      });
    }

    const updatedMemberIds = Array.from(
      new Set([
        ...group.participants.map((p) => p.toString()),
        ...normalizedIds,
      ])
    );

    group.participants = updatedMemberIds;
    await group.save();
    invalidateRelatedPeersCache(updatedMemberIds);

    const updatedGroup = await Group.findById(groupId)
      .select("-messages")
      .populate("participants", "fullName username profilePhoto gender")
      .populate("admin", "fullName username profilePhoto")
      .lean();

    const targetRooms = getGroupTargetRooms(groupId, updatedMemberIds);
    io.to(targetRooms).emit("newGroupCreated", updatedGroup);

    return res.status(200).json({
      success: true,
      message: "Members added successfully!",
      group: updatedGroup,
    });
  } catch (error) {
    console.error("addGroupMembers error:", error);
    return res.status(500).json({
      message: "Failed to add members",
      success: false,
    });
  }
};

// 6. Leave group (Must be a current member)
export const leaveGroup = async (req, res) => {
  try {
    const userId = req.id;
    const { groupId } = req.params;

    if (!isValidObjectId(groupId)) {
      return res.status(400).json({ message: "Invalid group ID", success: false });
    }

    const group = await Group.findById(groupId).select("-messages");
    if (!group) {
      return res.status(404).json({ message: "Group not found", success: false });
    }

    const isMember = group.participants.some(
      (pId) => pId.toString() === userId.toString()
    );
    if (!isMember) {
      return res.status(403).json({
        message: "You are not a member of this group",
        success: false,
      });
    }

    group.participants = group.participants.filter(
      (pId) => pId.toString() !== userId.toString()
    );

    if (group.participants.length === 0) {
      await Group.findByIdAndDelete(groupId);
    } else {
      // If admin left, assign admin to next participant
      if (group.admin.toString() === userId.toString()) {
        group.admin = group.participants[0];
      }
      await group.save();
    }

    try {
      io.in?.(`user:${String(userId)}`)?.socketsLeave?.(`group-chat-${String(groupId)}`);
    } catch {}
    io.to(`user:${String(userId)}`).emit("groupMemberRemoved", {
      groupId: String(groupId),
      memberId: String(userId),
      reason: "left",
    });

    if (group.participants.length > 0) {
      invalidateRelatedPeersCache([userId, ...group.participants]);
      const updatedGroup = await Group.findById(groupId)
        .select("-messages")
        .populate("participants", "fullName username profilePhoto gender")
        .populate("admin", "fullName username profilePhoto")
        .lean();
      const remainingRooms = getGroupTargetRooms(groupId, group.participants);
      io.to(remainingRooms).emit("groupUpdated", {
        groupId: String(groupId),
        group: updatedGroup,
      });
    }

    return res.status(200).json({
      success: true,
      message: "Left group successfully",
    });
  } catch (error) {
    console.error("leaveGroup error:", error);
    return res.status(500).json({
      message: "Failed to leave group",
      success: false,
    });
  }
};

// 7. Update Group Avatar / DP (Admin Only)
export const updateGroupAvatar = async (req, res) => {
  try {
    const userId = req.id;
    const { groupId } = req.params;
    const { groupAvatar } = req.body;

    if (!isValidObjectId(groupId)) {
      return res.status(400).json({ message: "Invalid group ID", success: false });
    }

    if (!groupAvatar) {
      return res.status(400).json({
        message: "Group avatar image is required",
        success: false,
      });
    }

    const group = await Group.findById(groupId).select("-messages");
    if (!group) {
      return res.status(404).json({ message: "Group not found", success: false });
    }

    if (String(group.admin) !== String(userId)) {
      return res.status(403).json({
        message: "Only the group admin can update group DP",
        success: false,
      });
    }

    group.groupAvatar = groupAvatar;
    await group.save();

    const populatedGroup = await Group.findById(groupId)
      .select("-messages")
      .populate("participants", "fullName username profilePhoto gender")
      .populate("admin", "fullName username profilePhoto")
      .lean();

    const targetRooms = getGroupTargetRooms(groupId, group.participants);
    io.to(targetRooms).emit("groupAvatarUpdated", {
      groupId,
      groupAvatar,
      group: populatedGroup,
    });

    return res.status(200).json({
      success: true,
      message: "Group DP updated successfully! 📸",
      group: populatedGroup,
    });
  } catch (error) {
    console.error("updateGroupAvatar error:", error);
    return res.status(500).json({
      message: "Failed to update group DP",
      success: false,
    });
  }
};

// 8. Pin or Unpin a message in a Group (Admin Only)
export const pinGroupMessage = async (req, res) => {
  try {
    const userId = req.id;
    const { groupId } = req.params;
    const { messageId = null, text = "", senderName = "" } = req.body;

    if (!isValidObjectId(groupId)) {
      return res.status(400).json({ message: "Invalid group ID", success: false });
    }

    const group = await Group.findById(groupId).select("-messages");
    if (!group) {
      return res.status(404).json({ message: "Group not found", success: false });
    }

    if (String(group.admin) !== String(userId)) {
      return res.status(403).json({
        message: "Only the group admin can pin or unpin messages",
        success: false,
      });
    }

    if (messageId) {
      if (!isValidObjectId(messageId)) {
        return res.status(400).json({ message: "Invalid message ID", success: false });
      }
      const targetMessage = await Message.findOne({ _id: messageId, groupId }).lean();
      if (!targetMessage) {
        return res.status(404).json({
          message: "Message does not belong to this group",
          success: false,
        });
      }
    }

    group.pinnedMessage = messageId
      ? { messageId, text, senderName }
      : { messageId: null, text: "", senderName: "" };
    await group.save();

    const targetRooms = getGroupTargetRooms(groupId, group.participants);
    io.to(targetRooms).emit("groupPinnedUpdated", {
      groupId,
      pinnedMessage: group.pinnedMessage,
    });

    return res.status(200).json({
      success: true,
      pinnedMessage: group.pinnedMessage,
      message: messageId ? "Message pinned! 📌" : "Message unpinned",
    });
  } catch (error) {
    console.error("pinGroupMessage error:", error);
    return res.status(500).json({
      message: "Failed to pin message",
      success: false,
    });
  }
};

// 9. Rename a Group / update description (Admin Only)
export const renameGroup = async (req, res) => {
  try {
    const userId = req.id;
    const { groupId } = req.params;
    const { name, description } = req.body;

    if (!isValidObjectId(groupId)) {
      return res.status(400).json({ message: "Invalid group ID", success: false });
    }

    const trimmedName = typeof name === "string" ? name.trim() : "";
    if (!trimmedName) {
      return res.status(400).json({ message: "Group name is required", success: false });
    }

    const group = await Group.findById(groupId).select("-messages");
    if (!group) {
      return res.status(404).json({ message: "Group not found", success: false });
    }

    if (String(group.admin) !== String(userId)) {
      return res.status(403).json({
        message: "Only the group admin can rename this group",
        success: false,
      });
    }

    group.name = trimmedName;
    if (typeof description === "string") {
      group.description = description.trim();
    }
    await group.save();

    const updatedGroup = await Group.findById(groupId)
      .select("-messages")
      .populate("participants", "fullName username profilePhoto gender")
      .populate("admin", "fullName username profilePhoto")
      .lean();

    const targetRooms = getGroupTargetRooms(groupId, group.participants);
    io.to(targetRooms).emit("groupUpdated", {
      groupId: String(groupId),
      group: updatedGroup,
    });

    return res.status(200).json({
      success: true,
      message: "Group updated successfully",
      group: updatedGroup,
    });
  } catch (error) {
    console.error("renameGroup error:", error);
    return res.status(500).json({
      message: "Failed to rename group",
      success: false,
    });
  }
};

// 10. Remove a member from a Group (Admin Only)
export const removeGroupMember = async (req, res) => {
  try {
    const userId = req.id;
    const { groupId } = req.params;
    const { memberId } = req.body;

    if (!isValidObjectId(groupId) || !isValidObjectId(memberId)) {
      return res.status(400).json({ message: "Invalid group or member ID", success: false });
    }

    const group = await Group.findById(groupId).select("-messages");
    if (!group) {
      return res.status(404).json({ message: "Group not found", success: false });
    }

    if (String(group.admin) !== String(userId)) {
      return res.status(403).json({
        message: "Only the group admin can remove members",
        success: false,
      });
    }

    if (String(group.admin) === String(memberId)) {
      return res.status(400).json({
        message: "Admin cannot remove themselves; use Leave Group instead",
        success: false,
      });
    }

    const isMember = group.participants.some((p) => String(p) === String(memberId));
    if (!isMember) {
      return res.status(404).json({
        message: "User is not a member of this group",
        success: false,
      });
    }

    group.participants = group.participants.filter((p) => String(p) !== String(memberId));
    await group.save();
    invalidateRelatedPeersCache([memberId, ...group.participants]);

    try {
      io.in?.(`user:${String(memberId)}`)?.socketsLeave?.(`group-chat-${String(groupId)}`);
    } catch {}

    const updatedGroup = await Group.findById(groupId)
      .select("-messages")
      .populate("participants", "fullName username profilePhoto gender")
      .populate("admin", "fullName username profilePhoto")
      .lean();

    const remainingRooms = getGroupTargetRooms(groupId, group.participants);
    io.to(`user:${String(memberId)}`).emit("groupMemberRemoved", {
      groupId: String(groupId),
      memberId: String(memberId),
      reason: "removed",
    });
    io.to(remainingRooms).emit("groupUpdated", {
      groupId: String(groupId),
      group: updatedGroup,
    });

    return res.status(200).json({
      success: true,
      message: "Member removed from group",
      group: updatedGroup,
    });
  } catch (error) {
    console.error("removeGroupMember error:", error);
    return res.status(500).json({
      message: "Failed to remove member",
      success: false,
    });
  }
};

