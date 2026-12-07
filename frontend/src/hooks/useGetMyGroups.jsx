import { useEffect, useCallback } from "react";
import axios from "axios";
import { useDispatch, useSelector } from "react-redux";
import { setGroups, addGroup } from "../redux/groupSlice";
import { BASE_URL } from "../config/api";

const useGetMyGroups = () => {
  const dispatch = useDispatch();
  const { authUser } = useSelector((store) => store.user);
  const { socket } = useSelector((store) => store.socket);

  const fetchGroups = useCallback(async () => {
    if (!authUser?._id || authUser._id === "demo-user-me") return;
    try {
      const res = await axios.get(`${BASE_URL}/api/v1/group/all`, {
        withCredentials: true,
      });
      if (res.data?.success && res.data.groups) {
        dispatch(setGroups(res.data.groups));

        if (socket) {
          res.data.groups.forEach((grp) => {
            socket.emit("joinGroupChat", { groupId: grp._id });
          });
        }
      }
    } catch (err) {
      console.error("fetchGroups error:", err);
    }
  }, [authUser?._id, socket, dispatch]);

  useEffect(() => {
    fetchGroups();
  }, [fetchGroups]);

  // Listen to newGroupCreated and reconnect room restoration via socket
  useEffect(() => {
    if (!socket) return;

    const handleNewGroup = (newGroup) => {
      if (!newGroup) return;
      dispatch(addGroup(newGroup));
      socket.emit("joinGroupChat", { groupId: newGroup._id });
    };

    const handleReconnect = () => {
      fetchGroups();
    };

    socket.on("newGroupCreated", handleNewGroup);
    socket.on("connect", handleReconnect);

    return () => {
      socket.off("newGroupCreated", handleNewGroup);
      socket.off("connect", handleReconnect);
    };
  }, [socket, dispatch, fetchGroups]);
};

export default useGetMyGroups;
