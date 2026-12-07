import { useEffect, useCallback } from "react";
import axios from "axios";
import { useDispatch, useSelector } from "react-redux";
import {
  setGroupMessages,
  prependGroupMessages,
  setGroupPagination,
} from "../redux/groupSlice";
import { BASE_URL } from "../config/api";

export const loadOlderGroupMessages = async (dispatch, groupId, nextCursor) => {
  if (!groupId || !nextCursor) return false;
  try {
    dispatch(setGroupPagination({ loadingMore: true }));
    const res = await axios.get(
      `${BASE_URL}/api/v1/group/messages/${groupId}?before=${encodeURIComponent(nextCursor)}`,
      { withCredentials: true }
    );
    const msgs = Array.isArray(res.data?.messages) ? res.data.messages : [];
    const pag = res.data?.pagination || { hasMore: false, nextCursor: null };
    dispatch(prependGroupMessages(msgs));
    dispatch(
      setGroupPagination({
        hasMore: Boolean(pag.hasMore),
        nextCursor: pag.nextCursor || null,
        loadingMore: false,
      })
    );
    return msgs.length > 0;
  } catch {
    dispatch(setGroupPagination({ loadingMore: false }));
    return false;
  }
};

const useGetGroupMessages = () => {
  const dispatch = useDispatch();
  const selectedGroupId = useSelector((store) => store.group.selectedGroup?._id);
  const { socket } = useSelector((store) => store.socket);

  const fetchMessages = useCallback(
    async (signal) => {
      if (!selectedGroupId) return;
      if (socket) {
        socket.emit("joinGroupChat", { groupId: selectedGroupId });
      }
      try {
        const res = await axios.get(
          `${BASE_URL}/api/v1/group/messages/${selectedGroupId}`,
          { withCredentials: true, ...(signal ? { signal } : {}) }
        );
        if (signal?.aborted) return;
        if (res.data?.success && res.data.messages) {
          dispatch(setGroupMessages(res.data.messages));
          dispatch(
            setGroupPagination({
              hasMore: Boolean(res.data.pagination?.hasMore),
              nextCursor: res.data.pagination?.nextCursor || null,
              loadingMore: false,
            })
          );
        }
      } catch (err) {
        if (axios.isCancel(err) || err?.name === "CanceledError" || signal?.aborted) {
          return;
        }
        console.error("fetchGroupMessages error:", err);
        dispatch(setGroupPagination({ hasMore: false, nextCursor: null, loadingMore: false }));
      }
    },
    [selectedGroupId, socket, dispatch]
  );

  useEffect(() => {
    if (!selectedGroupId) return;

    const controller = new AbortController();
    fetchMessages(controller.signal);

    const handleReconnect = () => {
      fetchMessages();
    };
    if (socket) {
      socket.on("connect", handleReconnect);
    }

    return () => {
      controller.abort();
      if (socket) {
        socket.off("connect", handleReconnect);
      }
    };
  }, [selectedGroupId, socket, fetchMessages]);
};

export default useGetGroupMessages;
