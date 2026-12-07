import { useEffect, useCallback } from "react";
import axios from "axios";
import { useDispatch, useSelector } from "react-redux";
import { setOtherUsers, setFriendsState } from "../redux/userSlice";
import { BASE_URL } from "../config/api";

const useGetOtherUsers = () => {
  const dispatch = useDispatch();
  const { authUser } = useSelector((store) => store.user);
  const { socket } = useSelector((store) => store.socket);

  const fetchFriends = useCallback(async () => {
    if (!authUser?._id) return;
    if (authUser._id === "demo-user-me") {
      dispatch(setOtherUsers([]));
      return;
    }
    try {
      dispatch(setFriendsState({ loading: true, error: null }));
      axios.defaults.withCredentials = true;
      const res = await axios.get(`${BASE_URL}/api/v1/user/`);
      if (Array.isArray(res.data)) {
        dispatch(setOtherUsers(res.data));
      } else {
        dispatch(setOtherUsers([]));
      }
    } catch (error) {
      console.log("Failed to fetch friends:", error);
      dispatch(
        setFriendsState({
          loading: false,
          error: error?.response?.data?.message || "Couldn't load conversations.",
        })
      );
    }
  }, [authUser?._id, dispatch]);

  useEffect(() => {
    fetchFriends();
  }, [fetchFriends]);

  useEffect(() => {
    if (!socket) return;
    const handleReconnect = () => {
      fetchFriends();
    };
    socket.on("connect", handleReconnect);
    return () => {
      socket.off("connect", handleReconnect);
    };
  }, [socket, fetchFriends]);

  return { refetch: fetchFriends };
};

export default useGetOtherUsers;
