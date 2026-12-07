import React, { useState } from "react";
import OtherUser from "./OtherUser";
import GroupItem from "./GroupItem";
import useGetOtherUsers from "../hooks/useGetOtherUsers";
import useGetMyGroups from "../hooks/useGetMyGroups";
import { useSelector, useDispatch } from "react-redux";
import { setIsCreateGroupOpen } from "../redux/groupSlice";
import {
  IoPersonAddOutline,
  IoShieldCheckmarkOutline,
  IoPeople,
  IoAdd,
} from "react-icons/io5";
import { FaWhatsapp } from "react-icons/fa";

const OtherUsers = ({ search = "", onOpenAddModal, activeFilter = "all" }) => {
  const { refetch: refetchFriends } = useGetOtherUsers();
  useGetMyGroups();

  const dispatch = useDispatch();
  const otherUsers = useSelector((store) => store.user.otherUsers);
  const friendsLoading = useSelector((store) => store.user.friendsLoading);
  const friendsError = useSelector((store) => store.user.friendsError);
  const authUsername = useSelector((store) => store.user.authUser?.username);
  const onlineUsers = useSelector((store) => store.user.onlineUsers);
  const groups = useSelector((store) => store.group.groups);
  const [groupCategory, setGroupCategory] = useState("All");
  const unreadCounts = useSelector((store) => store.message.unreadCounts);

  if (friendsError && (!otherUsers || otherUsers.length === 0)) {
    return (
      <div className="mx-1 my-3 p-4 rounded-2xl bg-red-950/30 border border-red-500/30 text-center flex flex-col items-center gap-2">
        <p className="text-xs font-semibold text-red-200">{friendsError}</p>
        <p className="text-[11px] text-[#8ea2c6]">
          Check your connection and try loading conversations again.
        </p>
        <button
          type="button"
          onClick={refetchFriends}
          className="px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition active:scale-95 cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  if (friendsLoading || otherUsers === null) {
    return (
      <div className="flex flex-col gap-2 py-1" aria-label="Loading conversations">
        {[0, 1, 2, 3, 4].map((idx) => (
          <div
            key={idx}
            className="flex items-center gap-3 p-2.5 rounded-2xl bg-[#0d1629]/60 border border-[#1d2b4f]/50 animate-pulse"
          >
            <div className="w-11 h-11 rounded-full bg-[#1a284a] shrink-0" />
            <div className="flex-1 space-y-2 min-w-0">
              <div className="h-3.5 bg-[#1a284a] rounded w-2/3" />
              <div className="h-2.5 bg-[#16223e] rounded w-1/2" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  const groupList = groups || [];
  const groupCategoryCounts = {
    All: groupList.length,
    Work: groupList.filter((g) => (g.category || "General") === "Work").length,
    Team: groupList.filter((g) => (g.category || "General") === "Team").length,
    General: groupList.filter((g) => (g.category || "General") === "General").length,
  };

  // Filter groups by search & active category tab
  const filteredGroups = groupList.filter((group) => {
    const matchesCategory =
      activeFilter !== "groups" ||
      groupCategory === "All" ||
      (group.category || "General") === groupCategory;
    if (!matchesCategory) return false;
    if (!search.trim()) return true;
    return (
      group.name?.toLowerCase().includes(search.toLowerCase()) ||
      group.description?.toLowerCase().includes(search.toLowerCase())
    );
  });

  // Filter users
  const filteredUsers = (otherUsers || []).filter((user) => {
    // Search match
    const matchesSearch =
      !search.trim() ||
      user.fullName?.toLowerCase().includes(search.toLowerCase()) ||
      user.username?.toLowerCase().includes(search.toLowerCase());

    if (!matchesSearch) return false;

    // Filter chip match
    if (activeFilter === "unread") {
      return (unreadCounts?.[user._id] || 0) > 0;
    }
    if (activeFilter === "favorites") {
      return onlineUsers?.includes(user._id);
    }
    if (activeFilter === "groups") {
      return false;
    }
    return true;
  });

  // Dedicated "Groups" Tab
  if (activeFilter === "groups") {
    return (
      <div className="flex flex-col bg-transparent">
        {/* Groups Header + Add Button */}
        <div className="flex items-center justify-between px-4 pt-2 pb-1.5">
          <h3 className="text-[17px] font-bold text-[#f1f5f9] tracking-tight">Groups</h3>
          <button
            type="button"
            onClick={() => dispatch(setIsCreateGroupOpen(true))}
            title="Create New Group"
            className="w-8 h-8 rounded-full bg-[#131e38] hover:bg-[#1e3a8a] border border-[#253966] text-[#93c5fd] hover:text-white flex items-center justify-center text-lg font-bold transition-all active:scale-95 shadow-xs"
          >
            +
          </button>
        </div>

        {/* Category Filter Tabs (All, Work, Team, General) */}
        <div className="flex items-center gap-1.5 px-3 pb-2 overflow-x-auto no-scrollbar">
          {["All", "Work", "Team", "General"].map((cat) => {
            const isActive = groupCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setGroupCategory(cat)}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold shrink-0 transition-all border ${
                  isActive
                    ? "bg-[#2563eb] text-white border-[#3b82f6] shadow-xs"
                    : "bg-[#0c1325]/90 text-[#94a3b8] border-[#182442] hover:text-[#e2e8f0] hover:border-[#253966]"
                }`}
              >
                <span>{cat}</span>
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                    isActive
                      ? "bg-white/25 text-white"
                      : "bg-[#162240] text-[#cbd5e1]"
                  }`}
                >
                  {groupCategoryCounts[cat] || 0}
                </span>
              </button>
            );
          })}
        </div>

        {/* Create Group Quick Button */}
        <div
          onClick={() => dispatch(setIsCreateGroupOpen(true))}
          className="mx-3 my-1.5 p-3 rounded-2xl bg-[#0c1325]/90 hover:bg-[#111c36] border border-[#182442] hover:border-[#253966] transition-all duration-200 cursor-pointer flex items-center gap-3 select-none relative shadow-xs group"
        >
          <div className="w-12 h-12 rounded-full bg-gradient-to-tr from-[#0f2240] to-[#1e3a8a] border border-[#2563eb]/40 text-[#38bdf8] flex items-center justify-center text-xl shadow-inner group-hover:scale-105 transition-transform">
            <IoAdd size={24} />
          </div>
          <div className="flex-1 min-w-0">
            <h4 className="text-[15px] font-semibold text-[#38bdf8] truncate flex items-center gap-1.5">
              <span>New Group</span>
            </h4>
            <p className="text-xs text-[#8ea2c6] truncate">
              Create a group and invite friends
            </p>
          </div>
        </div>

        {/* Groups List */}
        {filteredGroups.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 px-4 text-center bg-transparent">
            <div className="w-12 h-12 rounded-full bg-[#0d1629] text-[#38bdf8] border border-[#1d2b4f] flex items-center justify-center text-2xl mb-3 shadow-[0_0_15px_rgba(56,189,248,0.2)]">
              <IoPeople />
            </div>
            <p className="text-sm font-semibold text-[#e2e8f0] mb-1">
              {search ? `No group matching "${search}"` : "No groups yet"}
            </p>
            <p className="text-xs text-[#8ea2c6] mb-4 max-w-[220px]">
              Stay in touch with your family, friends, or team with group chat & calls!
            </p>
            <button
              onClick={() => dispatch(setIsCreateGroupOpen(true))}
              className="px-4 py-2 bg-gradient-to-r from-[#2563eb] to-[#3b82f6] text-white font-bold text-xs rounded-xl flex items-center gap-1.5 shadow-[0_0_12px_rgba(37,99,235,0.5)] transition active:scale-95 cursor-pointer"
            >
              <IoPeople size={16} />
              <span>Create New Group 👥</span>
            </button>
          </div>
        ) : (
          <div className="space-y-1">
            {filteredGroups.map((group) => (
              <GroupItem key={group._id} group={group} />
            ))}
          </div>
        )}
      </div>
    );
  }

  // Pure clean inbox if 0 accepted friends and 0 groups!
  if (otherUsers.length === 0 && (!groups || groups.length === 0)) {
    const inviteText = encodeURIComponent(
      `Hey! Connect with me on our real-time video & audio calling chat app: https://real-time-application-cyan.vercel.app\n\nMy Username is: "${authUsername || "User"}"\n(Search my username to start calling!)`
    );

    return (
      <div className="flex flex-col items-center justify-center py-8 px-6 text-center select-none bg-transparent">
        <div className="w-14 h-14 rounded-full bg-[#0d1629] border border-[#1d2b4f] flex items-center justify-center text-[#38bdf8] mb-3 shadow-[0_0_15px_rgba(56,189,248,0.2)]">
          <IoShieldCheckmarkOutline className="text-2xl" />
        </div>
        <h4 className="text-[15px] font-bold text-[#f1f5f9] mb-1">
          Clean & Private Inbox
        </h4>
        <p className="text-xs text-[#8ea2c6] leading-relaxed max-w-[240px] mb-4">
          No strangers can message or call you. Only people you send or accept requests from will appear here.
        </p>
        <div className="flex flex-col w-full max-w-[240px] gap-2">
          <button
            onClick={onOpenAddModal}
            className="w-full py-2.5 bg-gradient-to-r from-[#2563eb] to-[#3b82f6] text-white text-xs font-semibold rounded-xl flex items-center justify-center gap-2 shadow-[0_0_15px_rgba(37,99,235,0.4)] transition-all active:scale-95 cursor-pointer"
          >
            <IoPersonAddOutline className="text-sm" />
            <span>Find & Add Friends</span>
          </button>
          <a
            href={`https://api.whatsapp.com/send?text=${inviteText}`}
            target="_blank"
            rel="noreferrer"
            className="w-full py-2.5 bg-[#25D366] hover:bg-[#20ba59] text-[#0b141a] text-xs font-bold rounded-xl flex items-center justify-center gap-2 shadow-sm transition-all active:scale-95 cursor-pointer"
          >
            <FaWhatsapp className="text-base" />
            <span>Invite on WhatsApp</span>
          </a>
        </div>
      </div>
    );
  }

  // All / Unread / Favorites Feed
  const hasNoItems =
    filteredUsers.length === 0 &&
    (activeFilter !== "all" || filteredGroups.length === 0);

  if (hasNoItems) {
    return (
      <div className="flex flex-col items-center justify-center py-10 px-4 text-center bg-transparent">
        <p className="text-sm font-semibold text-[#f1f5f9] mb-1">
          {activeFilter === "unread"
            ? "No unread messages"
            : activeFilter === "favorites"
            ? "No online favorites right now"
            : `No contact matching "${search}"`}
        </p>
        <p className="text-xs text-[#8ea2c6] mb-3">
          Want to connect with someone new?
        </p>
        <button
          onClick={onOpenAddModal}
          className="px-3.5 py-1.5 bg-[#0d1629] hover:bg-[#152244] text-[#38bdf8] text-xs font-semibold rounded-lg flex items-center gap-1.5 transition-colors border border-[#1d2b4f] cursor-pointer"
        >
          <IoPersonAddOutline className="text-sm" />
          <span>Search All Users to Add</span>
        </button>
      </div>
    );
  }

  return (
    <div className="divide-y divide-[#202c33]/40 bg-[#0b141a]">
      {/* If "All" filter, render groups at top or in the list */}
      {activeFilter === "all" && filteredGroups.length > 0 && (
        <>
          {filteredGroups.map((group) => (
            <GroupItem key={group._id} group={group} />
          ))}
        </>
      )}

      {/* Render Direct User Chats */}
      {filteredUsers.map((user) => (
        <OtherUser key={user._id} user={user} />
      ))}
    </div>
  );
};

export default OtherUsers;
