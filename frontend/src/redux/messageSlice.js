import { createSlice } from "@reduxjs/toolkit";

const messageSlice = createSlice({
  name: "message",
  initialState: {
    messages: null,
    messagesLoading: false,
    messagesError: null,
    pagination: { hasMore: false, nextCursor: null, loadingMore: false },
    unreadCounts: {}, // { [userId]: number }
    lastMessages: {}, // { [userId]: { text: string, time: string, isMe?: boolean, seen?: boolean, delivered?: boolean } }
    replyingMessage: null, // { messageId, senderName, message, image }
  },
  reducers: {
    setReplyingMessage: (state, action) => {
      state.replyingMessage = action.payload;
    },
    clearReplyingMessage: (state) => {
      state.replyingMessage = null;
    },
    setMessagePagination: (state, action) => {
      state.pagination = {
        ...state.pagination,
        ...(action.payload || {}),
      };
    },
    setMessages: (state, action) => {
      state.messages = action.payload;
      state.messagesLoading = false;
      state.messagesError = null;
    },
    setMessagesState: (state, action) => {
      const { loading, error } = action.payload || {};
      if (typeof loading === "boolean") state.messagesLoading = loading;
      if (error !== undefined) state.messagesError = error;
    },
    prependMessages: (state, action) => {
      const older = Array.isArray(action.payload) ? action.payload : [];
      if (!state.messages) {
        state.messages = older;
        return;
      }
      const existingIds = new Set(state.messages.map((m) => String(m._id)));
      const uniqueOlder = older.filter((m) => m?._id && !existingIds.has(String(m._id)));
      if (uniqueOlder.length > 0) {
        state.messages = [...uniqueOlder, ...state.messages];
      }
    },
    addMessage: (state, action) => {
      if (!action.payload) return;
      if (!state.messages) {
        state.messages = [action.payload];
        return;
      }
      const newMsg = action.payload;
      const exists = state.messages.some(
        (m) =>
          (m._id && newMsg._id && String(m._id) === String(newMsg._id)) ||
          (m.clientMessageId &&
            newMsg.clientMessageId &&
            m.clientMessageId === newMsg.clientMessageId)
      );
      if (!exists) {
        state.messages.push(newMsg);
      }
    },
    replaceOptimisticMessage: (state, action) => {
      const { tempId, message } = action.payload || {};
      if (!state.messages || !tempId || !message) return;
      const alreadyHasReal = state.messages.some(
        (m) => m._id && message._id && String(m._id) === String(message._id) && String(m._id) !== String(tempId)
      );
      if (alreadyHasReal) {
        state.messages = state.messages.filter((m) => String(m._id) !== String(tempId));
        return;
      }
      const idx = state.messages.findIndex((m) => String(m._id) === String(tempId));
      if (idx !== -1) {
        state.messages[idx] = message;
      } else {
        state.messages.push(message);
      }
    },
    removeOptimisticMessage: (state, action) => {
      const tempId = action.payload;
      if (!state.messages || !tempId) return;
      state.messages = state.messages.filter((m) => String(m._id) !== String(tempId));
    },
    incrementUnreadCount: (state, action) => {
      const userId = action.payload;
      if (!userId) return;
      const current = state.unreadCounts[userId] || 0;
      state.unreadCounts[userId] = current + 1;
    },
    clearUnreadCount: (state, action) => {
      const userId = action.payload;
      if (!userId) return;
      state.unreadCounts[userId] = 0;
    },
    setLastMessage: (state, action) => {
      const { userId, text, time, isMe, seen, delivered } = action.payload || {};
      if (!userId) return;
      state.lastMessages[userId] = {
        text: text || "",
        time: time || new Date().toISOString(),
        isMe: !!isMe,
        seen: !!seen,
        delivered: !!delivered,
      };
    },
    markMessagesSeen: (state, action) => {
      const seenBy = action.payload;
      if (state.messages) {
        state.messages.forEach((msg) => {
          if (
            msg.isMe ||
            (seenBy && String(msg.receiverId) === String(seenBy))
          ) {
            msg.delivered = true;
            msg.seen = true;
          }
        });
      }
      if (seenBy && state.lastMessages[seenBy] && state.lastMessages[seenBy].isMe) {
        state.lastMessages[seenBy].delivered = true;
        state.lastMessages[seenBy].seen = true;
      }
    },
    markMessageDelivered: (state, action) => {
      const msgId = action.payload;
      if (state.messages) {
        const found = state.messages.find((m) => m._id === msgId);
        if (found) found.delivered = true;
      }
    },
    markMessagesDelivered: (state, action) => {
      const { deliveredTo, messageIds = [] } = action.payload || {};
      const idSet = new Set((messageIds || []).map(String));
      if (state.messages) {
        state.messages.forEach((msg) => {
          if (
            idSet.has(String(msg._id)) ||
            (deliveredTo && String(msg.receiverId) === String(deliveredTo))
          ) {
            msg.delivered = true;
          }
        });
      }
      if (deliveredTo && state.lastMessages[deliveredTo]?.isMe) {
        state.lastMessages[deliveredTo].delivered = true;
      }
    },
    updateMessageEdited: (state, action) => {
      const { messageId, message, editedAt } = action.payload || {};
      if (!messageId || !state.messages) return;
      const found = state.messages.find((m) => String(m._id) === String(messageId));
      if (found) {
        found.message = message;
        found.editedAt = editedAt || new Date().toISOString();
      }
    },
    updateMessageDeleted: (state, action) => {
      const { messageId, message, deletedAt } = action.payload || {};
      if (!messageId || !state.messages) return;
      const found = state.messages.find((m) => String(m._id) === String(messageId));
      if (found) {
        found.message = message || "This message was deleted";
        found.image = null;
        found.audio = null;
        found.file = undefined;
        found.poll = undefined;
        found.deletedAt = deletedAt || new Date().toISOString();
      }
    },
    removeMessageById: (state, action) => {
      const targetId = action.payload;
      if (!targetId || !state.messages) return;
      state.messages = state.messages.filter((m) => String(m._id) !== String(targetId));
    },
    updateMessageReactions: (state, action) => {
      const { messageId, reactions } = action.payload || {};
      if (!messageId || !state.messages) return;
      const found = state.messages.find((m) => String(m._id) === String(messageId));
      if (found) {
        found.reactions = reactions || [];
      }
    },
    updateMessagePoll: (state, action) => {
      const { messageId, poll } = action.payload || {};
      if (!messageId || !poll || !state.messages) return;
      const found = state.messages.find((m) => String(m._id) === String(messageId));
      if (found) {
        found.poll = poll;
      }
    },
  },
});

export const {
  setMessages,
  setMessagesState,
  prependMessages,
  setMessagePagination,
  addMessage,
  replaceOptimisticMessage,
  removeOptimisticMessage,
  setReplyingMessage,
  clearReplyingMessage,
  incrementUnreadCount,
  clearUnreadCount,
  setLastMessage,
  markMessagesSeen,
  markMessageDelivered,
  markMessagesDelivered,
  updateMessageReactions,
  updateMessagePoll,
  updateMessageEdited,
  updateMessageDeleted,
  removeMessageById,
} = messageSlice.actions;

export default messageSlice.reducer;