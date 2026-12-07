import './App.css';
import HomePage from './components/HomePage';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { lazy, Suspense, useEffect } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import io from "socket.io-client";
import { setSocket } from './redux/socketSlice';
import {
  setAuthUser,
  setOnlineUsers,
  setSelectedUser,
  setUserStatus,
  setUserStatuses,
} from './redux/userSlice';
import { SOCKET_URL } from './config/api';
import {
  clearAccessToken,
  getAccessToken,
  isExplicitAuthRejection,
  onCrossTabAuthSync,
  onCrossTabLogout,
  refreshAccessToken,
  restoreSession,
} from './utils/authTokenStore';
import useGetRealTimeMessage from './hooks/useGetRealTimeMessage';
import { CallProvider } from './context/CallContext';

const LazyLogin = lazy(() => import('./components/Login'));
const LazySignup = lazy(() => import('./components/Signup'));
const WhatsAppInAppModal = lazy(() => import('./components/WhatsAppInAppModal'));
const GroupCallModal = lazy(() => import('./components/GroupCallModal'));
const IncomingGroupCallAlert = lazy(() => import('./components/IncomingGroupCallAlert'));

const router = createBrowserRouter([
  {
    path: "/",
    element: <HomePage />,
  },
  {
    path: "/signup",
    element: (
      <Suspense fallback={<div className="w-full h-full bg-[#f0f2f5]" />}>
        <LazySignup />
      </Suspense>
    ),
  },
  {
    path: "/login",
    element: (
      <Suspense fallback={<div className="w-full h-full bg-[#f0f2f5]" />}>
        <LazyLogin />
      </Suspense>
    ),
  },
]);

function App() {
  const authUserId = useSelector((store) => store.user.authUser?._id);
  const dispatch = useDispatch();

  // Listen to incoming real-time socket messages and notifications
  useGetRealTimeMessage();

  useEffect(() => {
    const unsubLogout = onCrossTabLogout(() => {
      dispatch(setAuthUser(null));
      dispatch(setSelectedUser(null));
    });
    const unsubSync = onCrossTabAuthSync((syncedUser) => {
      if (syncedUser?._id && !authUserId) {
        dispatch(setAuthUser(syncedUser));
      }
    });
    return () => {
      unsubLogout();
      unsubSync();
    };
  }, [authUserId, dispatch]);

  useEffect(() => {
    const userId = authUserId;
    const isDemoUser = userId === "demo-user-me";
    if (!userId || isDemoUser) {
      dispatch(setSocket(null));
      return;
    }

    let cancelled = false;
    let socket = null;
    let handleVisibility = null;
    let handleOnlineRetry = null;
    let consecutiveAuthFailures = 0;
    const MAX_SOCKET_AUTH_RETRIES = 2;

    const connectSocketWithMemoryToken = () => {
      if (cancelled || socket) return;

      socket = io(SOCKET_URL, {
        auth: (cb) => {
          const token = getAccessToken();
          cb({ token: typeof token === "string" ? token : null });
        },
        withCredentials: true,
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
        timeout: 20000,
        transports: ["websocket", "polling"],
      });
      dispatch(setSocket(socket));

      socket.on("connect", () => {
        consecutiveAuthFailures = 0;
      });

      socket.on("getOnlineUsers", (onlineUsers) => {
        dispatch(setOnlineUsers(onlineUsers));
      });

      socket.on("getUserStatuses", (statuses) => {
        dispatch(setUserStatuses(statuses));
      });

      socket.on("userStatusChanged", ({ userId: changedId, userStatus }) => {
        dispatch(setUserStatus({ userId: changedId, userStatus }));
      });

      socket.on("auth:session_revoked", () => {
        clearAccessToken({ broadcast: true });
        dispatch(setAuthUser(null));
        dispatch(setSelectedUser(null));
      });

      let refreshingSocket = false;
      socket.on("connect_error", async (err) => {
        if (cancelled) return;
        const msg = String(err?.message || "");
        const isAuthError = /authentication error/i.test(msg);

        // Preserve session on network / 502 / Render cold-start outages; let Socket.IO retry normally
        if (!isAuthError) {
          return;
        }

        if (consecutiveAuthFailures >= MAX_SOCKET_AUTH_RETRIES) {
          clearAccessToken({ broadcast: true });
          dispatch(setAuthUser(null));
          dispatch(setSelectedUser(null));
          socket.disconnect();
          return;
        }

        if (refreshingSocket) return;
        refreshingSocket = true;
        consecutiveAuthFailures += 1;

        try {
          const newToken = await refreshAccessToken({ force: true });
          if (!cancelled && typeof newToken === "string" && newToken && socket) {
            socket.connect();
          }
        } catch (refreshErr) {
          if (!cancelled && isExplicitAuthRejection(refreshErr)) {
            clearAccessToken({ broadcast: true });
            dispatch(setAuthUser(null));
            dispatch(setSelectedUser(null));
            socket?.disconnect();
          }
        } finally {
          refreshingSocket = false;
        }
      });

      // Mobile phone screen wake / tab switch auto-reconnect
      handleVisibility = () => {
        if (document.visibilityState === "visible" && socket && !socket.connected) {
          socket.connect();
        }
      };
      document.addEventListener("visibilitychange", handleVisibility);
      window.addEventListener("focus", handleVisibility);
    };

    const initAuthenticatedSocket = async () => {
      if (!getAccessToken()) {
        try {
          const restored = await restoreSession();
          if (cancelled) return;
          if (!restored?.accessToken) {
            clearAccessToken({ broadcast: false });
            dispatch(setAuthUser(null));
            dispatch(setSelectedUser(null));
            dispatch(setSocket(null));
            return;
          }
        } catch (err) {
          if (cancelled) return;
          if (isExplicitAuthRejection(err)) {
            clearAccessToken({ broadcast: true });
            dispatch(setAuthUser(null));
            dispatch(setSelectedUser(null));
            dispatch(setSocket(null));
          } else {
            // Preserve user session on transient 502/503/504/network failure; retry when online/focused
            if (!handleOnlineRetry) {
              handleOnlineRetry = () => {
                if (!cancelled && !socket && !getAccessToken()) {
                  initAuthenticatedSocket();
                }
              };
              window.addEventListener("online", handleOnlineRetry);
              window.addEventListener("focus", handleOnlineRetry);
            }
          }
          return;
        }
      }

      if (handleOnlineRetry) {
        window.removeEventListener("online", handleOnlineRetry);
        window.removeEventListener("focus", handleOnlineRetry);
        handleOnlineRetry = null;
      }

      connectSocketWithMemoryToken();
    };

    initAuthenticatedSocket();

    return () => {
      cancelled = true;
      if (handleOnlineRetry) {
        window.removeEventListener("online", handleOnlineRetry);
        window.removeEventListener("focus", handleOnlineRetry);
      }
      if (handleVisibility) {
        document.removeEventListener("visibilitychange", handleVisibility);
        window.removeEventListener("focus", handleVisibility);
      }
      if (socket) {
        socket.close();
      }
    };
  }, [authUserId, dispatch]);


  return (
    <div className="fixed inset-0 w-full h-[100dvh] overflow-hidden bg-[#050814]">
      {/* WhatsApp In-App Webview Detector & 1-Tap Browser Breakout */}
      <Suspense fallback={null}>
        <WhatsAppInAppModal />
      </Suspense>
      <CallProvider>
        <RouterProvider router={router} />
        <Suspense fallback={null}>
          <GroupCallModal />
          <IncomingGroupCallAlert />
        </Suspense>
      </CallProvider>
    </div>
  );
}

export default App;
