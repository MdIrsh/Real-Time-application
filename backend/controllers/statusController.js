import mongoose from "mongoose";
import { Status } from "../models/statusModel.js";
import { User } from "../models/userModel.js";
import { io } from "../socket/socket.js";
import { fetchSafeAudioStream, SsrfBlockedError } from "../utils/ssrfGuard.js";

const isValidObjectId = (id) => mongoose.Types.ObjectId.isValid(String(id || ""));
const STATUS_TTL_MS = 24 * 60 * 60 * 1000;
let dummyCleanupDone = false;
let dummyCleanupPromise = null;

const purgeLegacyDummyStatusesOnce = async () => {
  if (dummyCleanupDone) return;
  if (dummyCleanupPromise) return dummyCleanupPromise;
  dummyCleanupPromise = (async () => {
    try {
      await Status.deleteMany({
        $or: [
          { user: null },
          { user: { $exists: false } },
          {
            userName: {
              $in: [
                "Pooja Sharma",
                "Vikram Malhotra",
                "Neha Verma",
                "Aman Khan",
                "Simran Kaur",
              ],
            },
          },
        ],
      });
      dummyCleanupDone = true;
    } finally {
      dummyCleanupPromise = null;
    }
  })();
  return dummyCleanupPromise;
};

const isStatusExpired = (statusDoc) => {
  if (!statusDoc?.createdAt) return false;
  return Date.now() - new Date(statusDoc.createdAt).getTime() >= STATUS_TTL_MS;
};

const getFriendRoomList = (userId, friends = []) => {
  const rooms = new Set([`user:${String(userId)}`]);
  for (const fId of friends || []) {
    if (fId) rooms.add(`user:${String(fId._id || fId)}`);
  }
  return Array.from(rooms);
};

const canAccessStatus = async (statusDoc, viewerId) => {
  if (!statusDoc?.user) return false;
  const ownerId = String(statusDoc.user?._id || statusDoc.user);
  if (ownerId === String(viewerId)) return true;

  const [viewer, owner] = await Promise.all([
    User.findById(viewerId).select("friends").lean(),
    User.findById(ownerId).select("friends").lean(),
  ]);

  const viewerHasOwner = Boolean(
    viewer?.friends?.some((f) => String(f) === ownerId)
  );
  const ownerHasViewer = Boolean(
    owner?.friends?.some((f) => String(f) === String(viewerId))
  );
  return viewerHasOwner && ownerHasViewer;
};

// Fetch active statuses strictly from self + accepted friends (past 24h)
export const getAllStatuses = async (req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    const currentUserId = req.id;

    // One-time startup purge instead of running a write lock deleteMany on every read
    await purgeLegacyDummyStatusesOnce();

    const currentUser = await User.findById(currentUserId).select("friends").lean();
    const candidateFriendIds = (currentUser?.friends || []).map((id) => String(id));
    let mutualFriendIds = candidateFriendIds;
    if (candidateFriendIds.length > 0) {
      const mutualDocs = await User.find({
        _id: { $in: candidateFriendIds },
        friends: currentUserId,
      })
        .select("_id")
        .lean();
      mutualFriendIds = mutualDocs.map((u) => String(u._id));
    }
    const visibleAuthorIds = [currentUserId, ...mutualFriendIds];

    // Fetch only own + accepted friends' statuses from past 24 hours
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const allStatuses = await Status.find({
      user: { $in: visibleAuthorIds },
      createdAt: { $gte: oneDayAgo },
    })
      .populate("user", "fullName username profilePhoto")
      .populate("viewers.user", "fullName username profilePhoto")
      .populate("reactions.user", "fullName username profilePhoto")
      .sort({ createdAt: -1 })
      .lean();

    // Deduplicate viewers on each status so every viewer appears at most once (WhatsApp standard)
    const deduplicateStatusViewers = (statusList) => {
      return statusList.map((status) => {
        const statusObj = status.toObject ? status.toObject() : { ...status };
        if (statusObj.viewers && statusObj.viewers.length > 1) {
          const seen = new Set();
          const cleanViewers = [];
          for (const v of statusObj.viewers) {
            const uId = String(v.user?._id || v.user || "");
            if (uId && !seen.has(uId)) {
              seen.add(uId);
              cleanViewers.push(v);
            }
          }
          statusObj.viewers = cleanViewers;
        }
        return statusObj;
      });
    };

    const cleanAllStatuses = deduplicateStatusViewers(allStatuses);

    // Separate My Statuses from Contact Statuses
    const myStatuses = cleanAllStatuses.filter(
      (s) => s.user && String(s.user._id || s.user) === String(currentUserId)
    );

    const otherStatuses = cleanAllStatuses.filter(
      (s) => s.user && String(s.user._id || s.user) !== String(currentUserId)
    );

    return res.status(200).json({
      success: true,
      myStatuses,
      otherStatuses,
      allStatuses: cleanAllStatuses,
    });
  } catch (error) {
    console.error("getAllStatuses error:", error);
    return res.status(500).json({ message: "Failed to fetch statuses" });
  }
};

export const createStatus = async (req, res) => {
  try {
    const authorId = req.id;
    const { mediaUrl, mediaType, caption, bgColor, song } = req.body;

    const user = await User.findById(authorId)
      .select("fullName username profilePhoto friends")
      .lean();
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    if (!mediaUrl && !caption && !song?.audioUrl) {
      return res.status(400).json({ message: "Status must have text, media or a song" });
    }

    const newStatus = await Status.create({
      user: authorId,
      userName: user.fullName || user.username || "User",
      userAvatar: user.profilePhoto || "",
      mediaUrl: mediaUrl || "",
      mediaType: mediaType || (mediaUrl ? "image" : "text"),
      caption: caption || "",
      bgColor: bgColor || "#128c7e",
      song: song || {},
      viewers: [],
    });

    const populatedStatus = {
      ...newStatus.toObject(),
      user: {
        _id: user._id,
        fullName: user.fullName,
        username: user.username,
        profilePhoto: user.profilePhoto,
      },
    };

    try {
      const targetRooms = getFriendRoomList(authorId, user.friends);
      io.to(targetRooms).emit("newStatus", populatedStatus);
    } catch (e) {
      console.error("Socket emit newStatus error:", e);
    }

    return res.status(201).json({
      success: true,
      status: populatedStatus,
      message: "Status published successfully!",
    });
  } catch (error) {
    console.error("createStatus error:", error);
    return res.status(500).json({ message: "Failed to create status" });
  }
};

export const viewStatus = async (req, res) => {
  try {
    const userId = req.id;
    const { statusId } = req.params;

    if (!isValidObjectId(statusId)) {
      return res.status(400).json({ message: "Invalid status ID" });
    }

    const status = await Status.findById(statusId);
    if (!status) {
      return res.status(404).json({ message: "Status not found" });
    }
    if (isStatusExpired(status)) {
      return res.status(410).json({ message: "Status has expired" });
    }

    const allowed = await canAccessStatus(status, userId);
    if (!allowed) {
      return res.status(403).json({ message: "Not authorized to view this status" });
    }

    // Find existing view by this user
    const existingIndex = status.viewers?.findIndex((v) => {
      const uId = String(v.user?._id || v.user || "");
      return uId && uId === String(userId);
    });

    const viewerUser = await User.findById(userId).select(
      "fullName username profilePhoto"
    );

    if (existingIndex === -1) {
      // First time this user views the status: add 1 unique view
      status.viewers.push({ user: userId, viewedAt: new Date() });
      await status.save();

      // Emit real-time statusViewed event only to status owner and viewer
      try {
        const ownerId = String(status.user?._id || status.user);
        const rooms = Array.from(
          new Set([`user:${ownerId}`, `user:${String(userId)}`])
        );
        io.to(rooms).emit("statusViewed", {
          statusId,
          viewer: {
            user: viewerUser,
            viewedAt: new Date(),
          },
        });
      } catch (e) {
        console.error("Socket emit statusViewed error:", e);
      }
    } else {
      // Repeat view by the same user: update viewedAt timestamp, do NOT increment view count!
      status.viewers[existingIndex].viewedAt = new Date();
      await status.save();
    }

    const updatedStatus = await Status.findById(statusId).populate(
      "viewers.user",
      "fullName username profilePhoto"
    );

    // Filter to strictly unique viewers
    const uniqueViewers = [];
    const seenUserIds = new Set();
    for (const v of updatedStatus?.viewers || []) {
      const uId = String(v.user?._id || v.user || "");
      if (uId && !seenUserIds.has(uId)) {
        seenUserIds.add(uId);
        uniqueViewers.push(v);
      }
    }

    return res.status(200).json({
      success: true,
      viewersCount: uniqueViewers.length,
      viewers: uniqueViewers,
    });
  } catch (error) {
    console.error("viewStatus error:", error);
    return res.status(500).json({ message: "Failed to view status" });
  }
};

export const reactToStatus = async (req, res) => {
  try {
    const userId = req.id;
    const { statusId } = req.params;
    const { emoji = "❤️" } = req.body;

    if (!isValidObjectId(statusId)) {
      return res.status(400).json({ message: "Invalid status ID" });
    }

    const status = await Status.findById(statusId);
    if (!status) {
      return res.status(404).json({ message: "Status not found" });
    }
    if (isStatusExpired(status)) {
      return res.status(410).json({ message: "Status has expired" });
    }

    const allowed = await canAccessStatus(status, userId);
    if (!allowed) {
      return res.status(403).json({ message: "Not authorized to react to this status" });
    }

    if (!status.reactions) status.reactions = [];
    const existingIndex = status.reactions.findIndex((r) => {
      const uId = String(r.user?._id || r.user || "");
      return uId && uId === String(userId) && r.emoji === emoji;
    });

    if (existingIndex === -1) {
      status.reactions.push({ user: userId, emoji, reactedAt: new Date() });
    } else {
      status.reactions[existingIndex].reactedAt = new Date();
    }

    await status.save();

    const reactorUser = await User.findById(userId).select(
      "fullName username profilePhoto"
    );

    const reactionObj = {
      user: reactorUser,
      emoji,
      reactedAt: new Date(),
    };

    try {
      const ownerId = String(status.user?._id || status.user);
      const rooms = Array.from(
        new Set([`user:${ownerId}`, `user:${String(userId)}`])
      );
      io.to(rooms).emit("statusReacted", {
        statusId,
        statusOwnerId: ownerId,
        reaction: reactionObj,
      });
    } catch (e) {
      console.error("Socket emit statusReacted error:", e);
    }

    return res.status(200).json({
      success: true,
      reactionsCount: status.reactions.length,
      reaction: reactionObj,
    });
  } catch (error) {
    console.error("reactToStatus error:", error);
    return res.status(500).json({ message: "Failed to react to status" });
  }
};

export const deleteStatus = async (req, res) => {
  try {
    const userId = req.id;
    const { statusId } = req.params;

    if (!isValidObjectId(statusId)) {
      return res.status(400).json({ message: "Invalid status ID" });
    }

    const status = await Status.findById(statusId);
    if (!status) {
      return res.status(404).json({ message: "Status not found" });
    }
    if (isStatusExpired(status)) {
      return res.status(410).json({ message: "Status has expired" });
    }

    if (String(status.user) !== String(userId)) {
      return res.status(403).json({ message: "Unauthorized to delete status" });
    }

    const owner = await User.findById(userId).select("friends").lean();
    await Status.findByIdAndDelete(statusId);

    try {
      const targetRooms = getFriendRoomList(userId, owner?.friends);
      io.to(targetRooms).emit("statusDeleted", statusId);
    } catch (e) {
      console.error("Socket emit statusDeleted error:", e);
    }

    return res.status(200).json({
      success: true,
      message: "Status deleted successfully",
    });
  } catch (error) {
    console.error("deleteStatus error:", error);
    return res.status(500).json({ message: "Failed to delete status" });
  }
};

function cleanHtml(str) {
  if (!str) return "";
  return str
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
}

// Live song search from music library & online catalog with genuine audio previews
export const searchSongs = async (req, res) => {
  try {
    const { query } = req.query;
    if (!query || !query.trim()) {
      return res.status(200).json({ success: true, songs: [] });
    }

    const q = query.trim();
    const songs = [];
    const seenUrls = new Set();
    const seenTitles = new Set();

    // 1. JioSaavn Autocomplete
    try {
      const autoUrl = `https://www.jiosaavn.com/api.php?__call=autocomplete.get&_format=json&_marker=0&cc=in&includeMetaTags=1&query=${encodeURIComponent(q)}`;
      const autoRes = await fetch(autoUrl, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
        signal: AbortSignal.timeout(8000),
      });
      if (autoRes.ok) {
        const autoData = await autoRes.json();
        if (autoData.songs && autoData.songs.data) {
          for (const item of autoData.songs.data) {
            const vlink = item.more_info?.vlink;
            const title = cleanHtml(item.title);
            const normTitle = title.toLowerCase().replace(/[^a-z0-9]/g, "");

            if (vlink && !seenUrls.has(vlink) && !seenTitles.has(normTitle)) {
              seenUrls.add(vlink);
              seenTitles.add(normTitle);
              const coverUrl = item.image
                ? item.image.replace(/50x50\.jpg|150x150\.jpg/, "500x500.jpg")
                : "https://c.saavncdn.com/179/World-Music-Day-Best-Of-Bollywood-Hits-Hindi-2026-20260622111029-500x500.jpg";
              const artist = cleanHtml(item.more_info?.primary_artists || item.description || "");
              const movie = cleanHtml(item.album || "");

              songs.push({
                id: `online_${item.id}`,
                title: `${title} • ${artist} ${movie ? `(${movie})` : ""}`.trim(),
                artist: artist || "Bollywood Hits",
                movie: movie || "Bollywood",
                category: cleanHtml(item.more_info?.language || "Online Hit"),
                audioUrl: vlink,
                coverUrl,
                isOnline: true,
              });
            }
          }
        }
      }
    } catch (e) {
      console.error("Autocomplete search error:", e.message);
    }

    // 2. JioSaavn Search Results (for additional songs)
    if (songs.length < 15) {
      try {
        const searchUrl = `https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&cc=in&includeMetaTags=1&p=1&n=25&q=${encodeURIComponent(q)}`;
        const searchRes = await fetch(searchUrl, {
          headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
          signal: AbortSignal.timeout(8000),
        });
        if (searchRes.ok) {
          const searchData = await searchRes.json();
          if (searchData.results) {
            for (const item of searchData.results) {
              const vlink = item.vlink;
              const title = cleanHtml(item.song);
              const normTitle = title.toLowerCase().replace(/[^a-z0-9]/g, "");

              if (vlink && !seenUrls.has(vlink) && !seenTitles.has(normTitle)) {
                seenUrls.add(vlink);
                seenTitles.add(normTitle);
                const coverUrl = item.image
                  ? item.image.replace(/50x50\.jpg|150x150\.jpg/, "500x500.jpg")
                  : "https://c.saavncdn.com/179/World-Music-Day-Best-Of-Bollywood-Hits-Hindi-2026-20260622111029-500x500.jpg";
                const artist = cleanHtml(item.primary_artists || item.singers || "");
                const movie = cleanHtml(item.album || "");

                songs.push({
                  id: `online_${item.id}`,
                  title: `${title} • ${artist} ${movie ? `(${movie})` : ""}`.trim(),
                  artist: artist || "Bollywood Hits",
                  movie: movie || "Bollywood",
                  category: cleanHtml(item.language || "Online Hit"),
                  audioUrl: vlink,
                  coverUrl,
                  isOnline: true,
                });
              }
            }
          }
        }
      } catch (e) {
        console.error("Search.getResults error:", e.message);
      }
    }

    return res.status(200).json({
      success: true,
      songs,
    });
  } catch (error) {
    console.error("searchSongs error:", error);
    return res.status(500).json({ message: "Failed to search songs" });
  }
};

// Reliable Audio Streaming Proxy:
// Solves ISP blocks, ad-blocker domain filters, and browser CORS issues for JioTune MP3 previews
// Hardened with strict SSRF domain allowlist, private IP blocking, redirect blocking, timeout, and size cap
export const streamAudio = async (req, res) => {
  try {
    const { url } = req.query;
    const { buffer, contentType, contentLength } = await fetchSafeAudioStream(url);

    res.setHeader("Content-Type", contentType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "public, max-age=86400");
    if (contentLength) {
      res.setHeader("Content-Length", String(contentLength));
    }

    return res.send(buffer);
  } catch (error) {
    if (error instanceof SsrfBlockedError) {
      return res.status(error.statusCode).json({
        message: error.message,
        success: false,
      });
    }
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      return res.status(504).json({
        message: "Upstream audio stream timed out",
        success: false,
      });
    }
    console.error("streamAudio error:", error?.message || error);
    return res.status(500).send("Error streaming audio");
  }
};


