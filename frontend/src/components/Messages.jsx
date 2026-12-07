import React, { useRef, useEffect, useState, useCallback, lazy, Suspense } from "react";
import Message from "./Message";
import useGetMessages, { loadOlderDirectMessages } from "../hooks/useGetMessages";
import useGetGroupMessages, { loadOlderGroupMessages } from "../hooks/useGetGroupMessages";
import { useSelector, useDispatch } from "react-redux";
import {
  setMessages,
  updateMessageDeleted,
  removeMessageById,
} from "../redux/messageSlice";
import {
  updateGroupMessageDeleted,
  removeGroupMessageById,
} from "../redux/groupSlice";
import { MetaAiRing, generateAiReply } from "../utils/metaAi";
import axios from "axios";
import { BASE_URL } from "../config/api";
import toast from "react-hot-toast";
import {
  IoClose,
  IoCopyOutline,
  IoArrowRedoOutline,
  IoTrashOutline,
} from "react-icons/io5";

const DeleteMessageModal = lazy(() => import("./DeleteMessageModal"));
const ForwardMessageModal = lazy(() => import("./ForwardMessageModal"));

const SUGGESTED_PROMPTS = [
  "💡 Tell me a fun science fact",
  "💻 How to create a React component?",
  "🌟 Ek motivational shayari sunao",
  "🎭 Tell me a funny joke",
  "📝 Help me write a professional email"
];

const formatDateDivider = (isoString) => {
  if (!isoString) return "";
  const msgDate = new Date(isoString);
  if (Number.isNaN(msgDate.getTime())) return "";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfMsg = new Date(msgDate.getFullYear(), msgDate.getMonth(), msgDate.getDate());
  const diffDays = Math.round((startOfToday - startOfMsg) / 86400000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  return msgDate.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: msgDate.getFullYear() !== now.getFullYear() ? "numeric" : undefined,
  });
};

const Messages = () => {
  const { refetch: refetchMessages } = useGetMessages();
  useGetGroupMessages();
  const dispatch = useDispatch();
  const { messages, messagesLoading, messagesError, pagination } = useSelector(
    (store) => store.message
  );
  const { selectedGroup, groupMessages, groupPagination } = useSelector((store) => store.group);
  const { selectedUser, authUser, typingUsers } = useSelector((store) => store.user);
  const scrollRef = useRef(null);
  const listContainerRef = useRef(null);
  const prevLastMsgIdRef = useRef(null);
  const restoringScrollRef = useRef(null);

  const [activeMenuId, setActiveMenuId] = useState(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [deleteTargets, setDeleteTargets] = useState([]);
  const [forwardTargets, setForwardTargets] = useState([]);
  const [isDeleting, setIsDeleting] = useState(false);

  const activeMessages = selectedGroup ? groupMessages : messages;
  const activePagination = selectedGroup ? groupPagination : pagination;
  const isMetaAi = selectedUser?._id === "meta-ai";
  const isTyping = Boolean(selectedUser?._id && typingUsers?.[selectedUser._id]);

  // Reset menu & selection mode whenever switching active conversation
  useEffect(() => {
    setActiveMenuId(null);
    setSelectionMode(false);
    setSelectedIds([]);
    setDeleteTargets([]);
    setForwardTargets([]);
  }, [selectedUser?._id, selectedGroup?._id]);

  // Close open context menu on outside click or Escape key
  useEffect(() => {
    if (!activeMenuId) return;
    const handleDismiss = () => setActiveMenuId(null);
    const handleEsc = (e) => {
      if (e.key === "Escape") setActiveMenuId(null);
    };
    window.addEventListener("click", handleDismiss);
    window.addEventListener("keydown", handleEsc);
    return () => {
      window.removeEventListener("click", handleDismiss);
      window.removeEventListener("keydown", handleEsc);
    };
  }, [activeMenuId]);

  const copyTextToClipboard = useCallback(async (text) => {
    if (!text) return false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }, []);

  const exitSelectionMode = useCallback(() => {
    setSelectionMode(false);
    setSelectedIds([]);
  }, []);

  const toggleSelectMessage = useCallback((msgId) => {
    if (!msgId) return;
    const idStr = String(msgId);
    setSelectedIds((prev) =>
      prev.includes(idStr) ? prev.filter((id) => id !== idStr) : [...prev, idStr]
    );
  }, []);

  const enterSelectModeWithMessage = useCallback((msgId) => {
    setActiveMenuId(null);
    setSelectionMode(true);
    setSelectedIds(msgId ? [String(msgId)] : []);
  }, []);

  const selectedMessagesList = (activeMessages || []).filter(
    (m) => m?._id && selectedIds.includes(String(m._id))
  );

  const isMessageEligibleForEveryone = useCallback(
    (msg) => {
      if (!msg || msg.deletedAt || msg.isTyping || msg.isSystem) return false;
      const idStr = String(msg._id || "");
      if (
        !idStr ||
        idStr.startsWith("user-msg-") ||
        idStr.startsWith("meta-ai-") ||
        idStr.startsWith("welcome-") ||
        msg.senderId === "meta-ai"
      ) {
        return false;
      }
      const senderIdRaw =
        typeof msg.senderId === "object" ? msg.senderId?._id : msg.senderId;
      const isMe =
        Boolean(msg.isMe) ||
        (authUser?._id && String(authUser._id) === String(senderIdRaw)) ||
        msg.senderId === "demo-user-me";
      const grpAdminId = selectedGroup?.admin?._id || selectedGroup?.admin;
      const isAdmin = Boolean(
        (msg.groupId || selectedGroup?._id) &&
          authUser?._id &&
          grpAdminId &&
          String(grpAdminId) === String(authUser._id)
      );
      return isMe || isAdmin;
    },
    [authUser?._id, selectedGroup]
  );

  const canDeleteAllForEveryone =
    deleteTargets.length > 0 && deleteTargets.every(isMessageEligibleForEveryone);

  const executeDelete = async (scope) => {
    if (!deleteTargets.length || isDeleting) return;
    setIsDeleting(true);
    const activeGrpId = selectedGroup?._id || null;
    try {
      for (const msg of deleteTargets) {
        const msgIdStr = String(msg._id || "");
        const isLocalOnly =
          msgIdStr.startsWith("user-msg-") ||
          msgIdStr.startsWith("meta-ai-") ||
          msgIdStr.startsWith("welcome-") ||
          authUser?._id === "demo-user-me";

        if (isLocalOnly) {
          dispatch(removeMessageById(msg._id));
          if (selectedUser?._id === "meta-ai") {
            const current = (messages || []).filter((m) => String(m._id) !== msgIdStr);
            localStorage.setItem("meta_ai_chat_history", JSON.stringify(current));
          }
          continue;
        }

        const res = await axios.delete(`${BASE_URL}/api/v1/message/${msg._id}`, {
          data: { scope },
          withCredentials: true,
        });

        if (scope === "me") {
          if (msg.groupId || activeGrpId) {
            dispatch(removeGroupMessageById(msg._id));
          } else {
            dispatch(removeMessageById(msg._id));
          }
        } else if (res.data?.success) {
          const deletedAt = res.data.message?.deletedAt || new Date().toISOString();
          const deletedText = res.data.message?.message || "This message was deleted";
          if (msg.groupId || activeGrpId) {
            dispatch(
              updateGroupMessageDeleted({
                messageId: msg._id,
                message: deletedText,
                deletedAt,
              })
            );
          } else {
            dispatch(
              updateMessageDeleted({
                messageId: msg._id,
                message: deletedText,
                deletedAt,
              })
            );
          }
        }
      }

      toast.success(
        deleteTargets.length > 1
          ? `${deleteTargets.length} messages deleted`
          : scope === "me"
          ? "Message deleted for you"
          : "Message deleted for everyone"
      );
      setDeleteTargets([]);
      if (selectionMode) exitSelectionMode();
    } catch (err) {
      toast.error(err?.response?.data?.message || "Failed to delete message");
    } finally {
      setIsDeleting(false);
    }
  };

  const handleBulkCopy = async () => {
    const texts = selectedMessagesList
      .filter((m) => !m.deletedAt && m.message && m.message !== "🎤 Voice message")
      .map((m) => m.message);
    if (!texts.length) {
      toast.error("No copyable text in selected messages");
      return;
    }
    const ok = await copyTextToClipboard(texts.join("\n"));
    if (ok) {
      toast.success("Copied to clipboard");
      exitSelectionMode();
    } else {
      toast.error("Copy failed");
    }
  };

  useEffect(() => {
    const container = listContainerRef.current;
    if (restoringScrollRef.current !== null && container) {
      const diff = container.scrollHeight - restoringScrollRef.current;
      container.scrollTop += Math.max(0, diff);
      restoringScrollRef.current = null;
      return;
    }

    const lastMsgId =
      activeMessages && activeMessages.length > 0
        ? String(activeMessages[activeMessages.length - 1]?._id || "")
        : null;
    if (lastMsgId !== prevLastMsgIdRef.current || isTyping) {
      prevLastMsgIdRef.current = lastMsgId;
      scrollRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [activeMessages, isTyping]);

  const handleLoadOlder = async () => {
    if (!activePagination?.hasMore || activePagination?.loadingMore || !activePagination?.nextCursor) {
      return;
    }
    if (listContainerRef.current) {
      restoringScrollRef.current = listContainerRef.current.scrollHeight;
    }
    if (selectedGroup?._id) {
      await loadOlderGroupMessages(dispatch, selectedGroup._id, activePagination.nextCursor);
    } else if (selectedUser?._id) {
      await loadOlderDirectMessages(dispatch, selectedUser._id, activePagination.nextCursor);
    }
  };

  const handleContainerScroll = () => {
    if (listContainerRef.current && listContainerRef.current.scrollTop <= 40) {
      handleLoadOlder();
    }
  };

  const handlePromptClick = async (promptText) => {
    const cleanPrompt = promptText.replace(/^[^\w\s]+/, "").trim();
    const userMsg = {
      _id: `user-msg-${Date.now()}`,
      senderId: authUser?._id,
      message: cleanPrompt,
      createdAt: new Date().toISOString()
    };
    const currentList = messages || [];
    const updatedWithUser = [...currentList, userMsg];

    const typingMsg = {
      _id: "meta-ai-typing",
      senderId: "meta-ai",
      message: "thinking...",
      isTyping: true,
      createdAt: new Date().toISOString(),
    };

    dispatch(setMessages([...updatedWithUser, typingMsg]));
    localStorage.setItem("meta_ai_chat_history", JSON.stringify(updatedWithUser));

    const aiReplyText = await generateAiReply(cleanPrompt);
    const aiMsg = {
      _id: `meta-ai-${Date.now()}`,
      senderId: "meta-ai",
      message: aiReplyText,
      createdAt: new Date().toISOString()
    };
    const finalMessages = [...updatedWithUser, aiMsg];
    dispatch(setMessages(finalMessages));
    localStorage.setItem("meta_ai_chat_history", JSON.stringify(finalMessages));
  };

  return (
    <div
      ref={listContainerRef}
      onScroll={handleContainerScroll}
      className="px-4 sm:px-6 py-4 flex-1 min-h-0 overflow-y-auto space-y-2.5"
    >
      {activePagination?.hasMore && (
        <div className="flex justify-center my-1">
          <button
            type="button"
            disabled={activePagination.loadingMore}
            onClick={handleLoadOlder}
            className="text-[11px] font-semibold text-[#1d4ed8] bg-white/90 hover:bg-blue-50 px-3 py-1 rounded-full shadow-xs border border-blue-200/70 transition disabled:opacity-50 cursor-pointer"
          >
            {activePagination.loadingMore ? "Loading older..." : "Load older messages"}
          </button>
        </div>
      )}
      {/* Meta AI Privacy Notice (only for Meta AI) */}
      {isMetaAi && (
        <div className="flex justify-center my-2">
          <div className="bg-white/90 text-[#54656f] text-[11px] font-medium px-4 py-1.5 rounded-full shadow-sm max-w-md text-center flex items-center gap-2 border border-blue-200/60">
            <span className="text-blue-500 font-bold">✨</span>
            <span>Meta AI uses Llama 3 to assist you. Messages are private and secure.</span>
          </div>
        </div>
      )}

      {/* Date Divider Badge */}
      {activeMessages && activeMessages.length > 0 && formatDateDivider(activeMessages[0]?.createdAt) && (
        <div className="flex justify-center my-2">
          <span className="bg-white/95 text-[#475569] text-xs font-medium px-4 py-1 rounded-full shadow-xs border border-blue-100/80">
            {formatDateDivider(activeMessages[0]?.createdAt)}
          </span>
        </div>
      )}

      {/* Meta AI Welcome Hero if only intro message */}
      {isMetaAi && messages && messages.length <= 1 && (
        <div className="flex flex-col items-center justify-center my-4 p-4 text-center">
          <MetaAiRing size="w-16 h-16" />
          <h3 className="text-lg font-bold text-[#111b21] mt-3">
            Ask Meta AI anything
          </h3>
          <p className="text-xs text-[#667781] max-w-sm mt-1">
            Tap on any suggested topic below or type your question in the chat box!
          </p>

          {/* Quick Prompt Chips */}
          <div className="flex flex-wrap gap-2 justify-center mt-4 max-w-md">
            {SUGGESTED_PROMPTS.map((prompt, idx) => (
              <button
                key={idx}
                onClick={() => handlePromptClick(prompt)}
                className="bg-white hover:bg-gray-50 active:scale-95 text-[#111b21] text-xs font-medium px-3 py-2 rounded-full border border-gray-200 shadow-sm transition-all text-left"
              >
                {prompt}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Messages */}
      {!selectedGroup && messagesError && (!activeMessages || activeMessages.length === 0) ? (
        <div className="flex flex-col items-center justify-center h-56 px-4 text-center">
          <div className="bg-white/95 border border-red-200 rounded-2xl p-5 shadow-sm max-w-xs space-y-2.5">
            <p className="text-sm font-semibold text-gray-800">Couldn&apos;t load messages</p>
            <p className="text-xs text-gray-500">{messagesError}</p>
            <button
              type="button"
              onClick={() => refetchMessages()}
              className="px-4 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition active:scale-95 cursor-pointer"
            >
              Retry
            </button>
          </div>
        </div>
      ) : !selectedGroup && messagesLoading && (!activeMessages || activeMessages.length === 0) ? (
        <div className="space-y-3 py-4" aria-label="Loading messages">
          {[false, true, false, true].map((isRight, idx) => (
            <div
              key={idx}
              className={`flex ${isRight ? "justify-end" : "justify-start"} animate-pulse`}
            >
              <div
                className={`h-11 rounded-2xl ${
                  isRight ? "bg-blue-200/60 w-48" : "bg-white/90 w-56 border border-blue-100/80"
                }`}
              />
            </div>
          ))}
        </div>
      ) : activeMessages && activeMessages.length > 0 ? (
        <>
          {selectionMode && (
            <div className="sticky top-0 z-30 mb-2 bg-white/95 backdrop-blur-md border border-blue-200 rounded-2xl px-3.5 py-2 shadow-md flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={exitSelectionMode}
                  aria-label="Cancel selection"
                  className="w-7 h-7 rounded-full hover:bg-slate-100 text-slate-600 flex items-center justify-center cursor-pointer"
                >
                  <IoClose size={17} />
                </button>
                <span className="text-xs font-bold text-slate-800">
                  {selectedIds.length} selected
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!selectedMessagesList.length}
                  onClick={handleBulkCopy}
                  className="px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40"
                >
                  <IoCopyOutline size={13} />
                  <span>Copy</span>
                </button>
                <button
                  type="button"
                  disabled={!selectedMessagesList.length}
                  onClick={() => setForwardTargets(selectedMessagesList.filter((m) => !m.deletedAt))}
                  className="px-2.5 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40"
                >
                  <IoArrowRedoOutline size={13} />
                  <span>Forward</span>
                </button>
                <button
                  type="button"
                  disabled={!selectedMessagesList.length}
                  onClick={() => setDeleteTargets(selectedMessagesList)}
                  className="px-2.5 py-1.5 rounded-xl bg-red-50 hover:bg-red-100 text-red-600 text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40"
                >
                  <IoTrashOutline size={13} />
                  <span>Delete</span>
                </button>
              </div>
            </div>
          )}
          {activeMessages.map((message) => (
            <Message
              key={message._id}
              message={message}
              isMenuOpen={String(activeMenuId) === String(message._id)}
              onToggleMenu={(id) =>
                setActiveMenuId((prev) => (String(prev) === String(id) ? null : id))
              }
              onCloseMenu={() => setActiveMenuId(null)}
              onCopyText={copyTextToClipboard}
              onRequestDelete={(msg) => {
                setActiveMenuId(null);
                setDeleteTargets([msg]);
              }}
              onRequestForward={(msg) => {
                setActiveMenuId(null);
                setForwardTargets([msg]);
              }}
              selectionMode={selectionMode}
              isSelected={Boolean(message?._id && selectedIds.includes(String(message._id)))}
              onToggleSelect={toggleSelectMessage}
              onEnterSelectMode={enterSelectModeWithMessage}
            />
          ))}
        </>
      ) : (
        <div className="flex flex-col items-center justify-center h-48 text-[#667781] text-sm">
          <p className="bg-white/80 px-4 py-2 rounded-xl shadow-sm">
            {selectedGroup
              ? "No messages yet in this group. Say hello! 👋"
              : "Say hello to start the conversation! 👋"}
          </p>
        </div>
      )}

      {/* Live Typing Indicator Bubble */}
      {isTyping && (
        <div className="flex items-center gap-2 my-2 animate-fadeIn">
          <div className="bg-white rounded-2xl rounded-bl-sm px-3.5 py-2 shadow-sm border border-blue-100/80 flex items-center gap-1.5 w-fit">
            <span className="text-xs text-[#64748b] font-medium mr-0.5">typing</span>
            <span className="w-1.5 h-1.5 bg-[#2563eb] rounded-full animate-bounce [animation-delay:-0.3s]"></span>
            <span className="w-1.5 h-1.5 bg-[#2563eb] rounded-full animate-bounce [animation-delay:-0.15s]"></span>
            <span className="w-1.5 h-1.5 bg-[#2563eb] rounded-full animate-bounce"></span>
          </div>
        </div>
      )}
      <div ref={scrollRef} />
      <Suspense fallback={null}>
        {deleteTargets.length > 0 && (
          <DeleteMessageModal
            isOpen={deleteTargets.length > 0}
            count={deleteTargets.length}
            canDeleteForEveryone={canDeleteAllForEveryone}
            isDeleting={isDeleting}
            onDeleteForMe={() => executeDelete("me")}
            onDeleteForEveryone={() => executeDelete("everyone")}
            onClose={() => !isDeleting && setDeleteTargets([])}
          />
        )}
        {forwardTargets.length > 0 && (
          <ForwardMessageModal
            isOpen={forwardTargets.length > 0}
            messagesToForward={forwardTargets}
            onClose={() => setForwardTargets([])}
            onComplete={exitSelectionMode}
          />
        )}
      </Suspense>
    </div>
  );
};

export default Messages;
