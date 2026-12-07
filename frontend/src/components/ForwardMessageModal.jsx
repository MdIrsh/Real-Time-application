import React, { useState, useEffect } from "react";
import { useSelector, useDispatch } from "react-redux";
import axios from "axios";
import toast from "react-hot-toast";
import {
  IoClose,
  IoSearchOutline,
  IoSend,
  IoCheckmarkCircle,
  IoArrowRedoOutline,
  IoPeople,
} from "react-icons/io5";
import { getAvatarUrl, handleImageError } from "../utils/avatar";
import { BASE_URL } from "../config/api";
import { addMessage, setLastMessage } from "../redux/messageSlice";
import { addGroupMessage } from "../redux/groupSlice";

/**
 * Forward one or more selected messages to accepted friends or groups.
 */
const ForwardMessageModal = ({ isOpen, messagesToForward = [], onClose, onComplete }) => {
  const dispatch = useDispatch();
  const { otherUsers, selectedUser } = useSelector((store) => store.user);
  const { groups, selectedGroup } = useSelector((store) => store.group);

  const [search, setSearch] = useState("");
  const [selectedTargets, setSelectedTargets] = useState([]);
  const [isSending, setIsSending] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setSearch("");
      setSelectedTargets([]);
      return;
    }
    const onKeyDown = (e) => {
      if (e.key === "Escape" && !isSending) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, isSending, onClose]);

  if (!isOpen || !messagesToForward.length) return null;

  const q = search.trim().toLowerCase();
  const realFriends = (otherUsers || []).filter(
    (u) => u?._id && u._id !== "meta-ai" && !String(u._id).startsWith("demo-contact")
  );
  const filteredFriends = realFriends.filter((u) =>
    (u.fullName || u.username || "").toLowerCase().includes(q)
  );
  const filteredGroups = (groups || []).filter((g) =>
    (g.name || "").toLowerCase().includes(q)
  );

  const toggleTarget = (type, id) => {
    const key = `${type}:${id}`;
    setSelectedTargets((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]
    );
  };

  const handleForwardSend = async () => {
    if (!selectedTargets.length || isSending) return;
    setIsSending(true);
    let sentCount = 0;

    try {
      for (const targetKey of selectedTargets) {
        const [targetType, targetId] = targetKey.split(":");
        for (const msg of messagesToForward) {
          if (msg?.deletedAt) continue;
          const payload = {};
          if (msg.message && msg.message !== "🎤 Voice message") payload.message = msg.message;
          if (msg.image) payload.image = msg.image;
          if (msg.audio) {
            payload.audio = msg.audio;
            payload.audioDuration = msg.audioDuration || 0;
          }
          if (msg.file?.url) payload.file = msg.file;
          if (
            !payload.message &&
            !payload.image &&
            !payload.audio &&
            !payload.file?.url
          ) {
            continue;
          }

          if (targetType === "group") {
            const res = await axios.post(
              `${BASE_URL}/api/v1/group/send/${targetId}`,
              payload,
              { withCredentials: true }
            );
            const created = res.data?.message;
            if (created) {
              if (selectedGroup?._id && String(selectedGroup._id) === String(targetId)) {
                dispatch(addGroupMessage(created));
              }
              sentCount += 1;
            }
          } else {
            const res = await axios.post(
              `${BASE_URL}/api/v1/message/send/${targetId}`,
              payload,
              { withCredentials: true }
            );
            const created = res.data?.newMessage;
            if (created) {
              if (selectedUser?._id && String(selectedUser._id) === String(targetId)) {
                dispatch(addMessage(created));
              }
              dispatch(
                setLastMessage({
                  userId: targetId,
                  text: created.message || (created.image ? "📷 Photo" : "Forwarded message"),
                  time: created.createdAt || new Date().toISOString(),
                  isMe: true,
                  delivered: created.delivered,
                  seen: false,
                })
              );
              sentCount += 1;
            }
          }
        }
      }

      if (sentCount > 0) {
        toast.success(`Forwarded to ${selectedTargets.length} chat${selectedTargets.length > 1 ? "s" : ""}`);
      } else {
        toast.error("Selected message content cannot be forwarded");
      }
      onComplete?.();
      onClose();
    } catch (err) {
      toast.error(err?.response?.data?.message || "Failed to forward message");
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4 animate-fade-in"
      onClick={() => !isSending && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Forward message"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[82vh]"
      >
        <div className="px-4 py-3.5 border-b border-slate-100 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center">
              <IoArrowRedoOutline size={18} />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Forward {messagesToForward.length > 1 ? `${messagesToForward.length} messages` : "message"}
              </h3>
              <p className="text-[11px] text-slate-500">Select contacts or groups</p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSending}
            onClick={onClose}
            aria-label="Close forward modal"
            className="w-8 h-8 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 flex items-center justify-center cursor-pointer"
          >
            <IoClose size={19} />
          </button>
        </div>

        <div className="p-3 border-b border-slate-100 shrink-0">
          <div className="relative flex items-center">
            <IoSearchOutline className="absolute left-3 text-slate-400 text-base" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search friends or groups..."
              className="w-full bg-slate-100 text-sm text-slate-800 pl-9 pr-3 py-2 rounded-xl outline-hidden border border-transparent focus:border-blue-400 focus:bg-white transition"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {filteredGroups.length > 0 && (
            <div className="px-2 pt-1 pb-0.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Groups
            </div>
          )}
          {filteredGroups.map((g) => {
            const isPicked = selectedTargets.includes(`group:${g._id}`);
            return (
              <button
                key={g._id}
                type="button"
                onClick={() => toggleTarget("group", g._id)}
                className={`w-full flex items-center justify-between p-2.5 rounded-xl transition cursor-pointer ${
                  isPicked ? "bg-blue-50 border border-blue-200" : "hover:bg-slate-50 border border-transparent"
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-full bg-blue-100 text-blue-700 flex items-center justify-center shrink-0">
                    <IoPeople size={18} />
                  </div>
                  <span className="text-sm font-semibold text-slate-800 truncate">{g.name}</span>
                </div>
                <div
                  className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
                    isPicked ? "text-blue-600" : "border-2 border-slate-300"
                  }`}
                >
                  {isPicked && <IoCheckmarkCircle size={20} />}
                </div>
              </button>
            );
          })}

          {filteredFriends.length > 0 && (
            <div className="px-2 pt-2 pb-0.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Friends
            </div>
          )}
          {filteredFriends.map((u) => {
            const isPicked = selectedTargets.includes(`user:${u._id}`);
            return (
              <button
                key={u._id}
                type="button"
                onClick={() => toggleTarget("user", u._id)}
                className={`w-full flex items-center justify-between p-2.5 rounded-xl transition cursor-pointer ${
                  isPicked ? "bg-blue-50 border border-blue-200" : "hover:bg-slate-50 border border-transparent"
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <img
                    src={getAvatarUrl(u)}
                    alt={u.fullName || "User"}
                    className="w-9 h-9 rounded-full object-cover border border-slate-200 shrink-0"
                    onError={(e) => handleImageError(e, u.fullName)}
                  />
                  <div className="text-left min-w-0">
                    <p className="text-sm font-semibold text-slate-800 truncate">{u.fullName}</p>
                    <p className="text-[11px] text-slate-400 truncate">@{u.username}</p>
                  </div>
                </div>
                <div
                  className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
                    isPicked ? "text-blue-600" : "border-2 border-slate-300"
                  }`}
                >
                  {isPicked && <IoCheckmarkCircle size={20} />}
                </div>
              </button>
            );
          })}

          {filteredFriends.length === 0 && filteredGroups.length === 0 && (
            <div className="py-10 text-center text-xs text-slate-400">
              No accepted contacts or groups match your search.
            </div>
          )}
        </div>

        <div className="px-4 py-3 border-t border-slate-100 bg-slate-50 flex items-center justify-between gap-3 shrink-0">
          <span className="text-xs font-medium text-slate-500">
            {selectedTargets.length} selected
          </span>
          <button
            type="button"
            disabled={!selectedTargets.length || isSending}
            onClick={handleForwardSend}
            className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          >
            <IoSend size={14} />
            <span>{isSending ? "Forwarding..." : "Forward"}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default ForwardMessageModal;
