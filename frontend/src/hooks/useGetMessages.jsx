import { useEffect, useCallback } from "react";
import axios from "axios";
import { useDispatch, useSelector } from "react-redux";
import {
  setMessages,
  setMessagesState,
  prependMessages,
  setMessagePagination,
} from "../redux/messageSlice";
import { getInitialMetaAiMessages } from "../utils/metaAi";
import { BASE_URL } from "../config/api";

export const loadOlderDirectMessages = async (dispatch, peerId, nextCursor) => {
  if (!peerId || !nextCursor || peerId === "meta-ai" || peerId.startsWith("demo-contact")) {
    return false;
  }
  try {
    dispatch(setMessagePagination({ loadingMore: true }));
    const res = await axios.get(
      `${BASE_URL}/api/v1/message/${peerId}?before=${encodeURIComponent(nextCursor)}&paginated=true`,
      { withCredentials: true }
    );
    const msgs = Array.isArray(res.data?.messages) ? res.data.messages : [];
    const pag = res.data?.pagination || { hasMore: false, nextCursor: null };
    dispatch(prependMessages(msgs));
    dispatch(
      setMessagePagination({
        hasMore: Boolean(pag.hasMore),
        nextCursor: pag.nextCursor || null,
        loadingMore: false,
      })
    );
    return msgs.length > 0;
  } catch {
    dispatch(setMessagePagination({ loadingMore: false }));
    return false;
  }
};

const useGetMessages = () => {
  const selectedUserId = useSelector((store) => store.user.selectedUser?._id);
  const { socket } = useSelector((store) => store.socket);
  const dispatch = useDispatch();

  const fetchMessages = useCallback(
    async (maybeSignal) => {
      if (!selectedUserId) return;
      const signal =
        maybeSignal &&
        typeof maybeSignal.aborted === "boolean" &&
        typeof maybeSignal.addEventListener === "function"
          ? maybeSignal
          : undefined;

      if (
        socket &&
        selectedUserId !== "meta-ai" &&
        !selectedUserId.startsWith("demo-contact")
      ) {
        socket.emit("markAsSeen", { senderId: selectedUserId });
      }

      if (selectedUserId === "meta-ai") {
        dispatch(setMessagePagination({ hasMore: false, nextCursor: null, loadingMore: false }));
        const saved = localStorage.getItem("meta_ai_chat_history");
        if (saved) {
          try {
            dispatch(setMessages(JSON.parse(saved)));
          } catch {
            const initial = getInitialMetaAiMessages();
            dispatch(setMessages(initial));
            localStorage.setItem("meta_ai_chat_history", JSON.stringify(initial));
          }
        } else {
          const initial = getInitialMetaAiMessages();
          dispatch(setMessages(initial));
          localStorage.setItem("meta_ai_chat_history", JSON.stringify(initial));
        }
        return;
      }

      if (selectedUserId.startsWith("demo-contact")) {
        dispatch(setMessagePagination({ hasMore: false, nextCursor: null, loadingMore: false }));
        dispatch(
          setMessages([
            {
              _id: `welcome-${selectedUserId}`,
              senderId: selectedUserId,
              message: `Hey! Thanks for checking out my chat application. You can send text, emojis, photos, or use the mic button 🎙️!`,
              createdAt: new Date().toISOString(),
            },
          ])
        );
        return;
      }

      try {
        dispatch(setMessagesState({ loading: true, error: null }));
        axios.defaults.withCredentials = true;
        const res = await axios.get(
          `${BASE_URL}/api/v1/message/${selectedUserId}?paginated=true`,
          signal ? { signal } : undefined
        );
        if (signal?.aborted) return;
        if (res.data && Array.isArray(res.data.messages)) {
          dispatch(setMessages(res.data.messages));
          dispatch(
            setMessagePagination({
              hasMore: Boolean(res.data.pagination?.hasMore),
              nextCursor: res.data.pagination?.nextCursor || null,
              loadingMore: false,
            })
          );
        } else {
          dispatch(setMessages(Array.isArray(res.data) ? res.data : []));
          dispatch(
            setMessagePagination({
              hasMore: res.headers?.["x-has-more"] === "true",
              nextCursor: res.headers?.["x-next-cursor"] || null,
              loadingMore: false,
            })
          );
        }
      } catch (error) {
        if (axios.isCancel(error) || error?.name === "CanceledError" || signal?.aborted) {
          return;
        }
        console.log("Failed to load messages:", error);
        dispatch(setMessagePagination({ hasMore: false, nextCursor: null, loadingMore: false }));
        dispatch(setMessages([]));
        dispatch(
          setMessagesState({
            loading: false,
            error: error?.response?.data?.message || "Couldn't load chat history.",
          })
        );
      }
    },
    [selectedUserId, socket, dispatch]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchMessages(controller.signal);
    return () => controller.abort();
  }, [fetchMessages]);

  // Recover missed messages & read state after socket reconnect
  useEffect(() => {
    if (!socket || !selectedUserId || selectedUserId === "meta-ai") return;
    const handleReconnect = () => {
      fetchMessages();
    };
    socket.on("connect", handleReconnect);
    return () => {
      socket.off("connect", handleReconnect);
    };
  }, [socket, selectedUserId, fetchMessages]);

  return { refetch: fetchMessages };
};

export default useGetMessages;
