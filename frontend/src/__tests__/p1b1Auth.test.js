import React from "react";
import { render, act } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import axios from "axios";
import ioMock from "socket.io-client";
import App from "../App";
import userReducer from "../redux/userSlice";
import socketReducer from "../redux/socketSlice";
import messageReducer from "../redux/messageSlice";
import groupReducer from "../redux/groupSlice";
import statusReducer from "../redux/statusSlice";
import reelReducer from "../redux/reelSlice";
import groupCallReducer from "../redux/groupCallSlice";
import {
  clearAccessToken,
  getAccessToken,
  refreshAccessToken,
  restoreSession,
  setAccessToken,
} from "../utils/authTokenStore";
import { setupAxiosAuth } from "../utils/setupAxiosAuth";

// Helper factory to create isolated Redux store per test
const createTestStore = (preloadedAuthUser = null) =>
  configureStore({
    reducer: {
      user: userReducer,
      socket: socketReducer,
      message: messageReducer,
      group: groupReducer,
      status: statusReducer,
      reel: reelReducer,
      groupCall: groupCallReducer,
    },
    preloadedState: {
      user: {
        authUser: preloadedAuthUser,
        otherUsers: null,
        selectedUser: null,
        onlineUsers: null,
        userStatuses: {},
        typingUsers: {},
        friendRequests: { received: [], sent: [] },
      },
    },
  });

const makeFakeJwt = (expOffsetSec = 900) => {
  const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = btoa(
    JSON.stringify({
      userId: "u1",
      typ: "access",
      tv: 0,
      sid: "s1",
      exp: Math.floor(Date.now() / 1000) + expOffsetSec,
    })
  );
  return `${header}.${payload}.sig`;
};

// Mock child components for isolated App.js Socket.IO lifecycle testing
let mockSocketInstance = null;
const mockSocketListeners = {};
jest.mock("socket.io-client", () => jest.fn());

jest.mock(
  "react-router-dom",
  () => ({
    createBrowserRouter: jest.fn(() => ({})),
    RouterProvider: () => <div data-testid="router-provider" />,
  }),
  { virtual: true }
);

jest.mock("../components/HomePage", () => () => <div data-testid="home-page" />);
jest.mock("../components/Login", () => () => <div data-testid="login-page" />);
jest.mock("../components/Signup", () => () => <div data-testid="signup-page" />);
jest.mock("../components/WhatsAppInAppModal", () => () => null);
jest.mock("../components/GroupCallModal", () => () => null);
jest.mock("../components/IncomingGroupCallAlert", () => () => null);
jest.mock("../context/CallContext", () => ({
  CallProvider: ({ children }) => <>{children}</>,
}));
jest.mock("../hooks/useGetRealTimeMessage", () => () => {});

describe("P1-B1 Frontend Auth Token Store, Interceptors & Socket Retry Tests", () => {
  beforeEach(() => {
    localStorage.clear();
    clearAccessToken({ broadcast: false });
    jest.restoreAllMocks();
    Object.keys(mockSocketListeners).forEach((k) => delete mockSocketListeners[k]);
    mockSocketInstance = null;
    ioMock.mockImplementation(() => {
      mockSocketInstance = {
        connected: false,
        on: jest.fn((event, cb) => {
          mockSocketListeners[event] = cb;
        }),
        off: jest.fn(),
        emit: jest.fn(),
        connect: jest.fn(),
        close: jest.fn(),
        disconnect: jest.fn(),
      };
      return mockSocketInstance;
    });
  });

  test("1. Simultaneous restoreSession() and refreshAccessToken() always return normalized string accessToken (never [object Object])", async () => {
    const freshToken = makeFakeJwt(900);
    const nonDemoUser = { _id: "65f1234567890abcdef12345", username: "tester" };
    localStorage.setItem("chat-user", JSON.stringify(nonDemoUser));

    let resolvePost;
    const postSpy = jest.spyOn(axios, "post").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePost = resolve;
        })
    );

    const pRestore = restoreSession();
    const pRefresh = refreshAccessToken({ force: true });

    // Trigger response after both callers are awaiting the shared in-flight refresh
    await act(async () => {
      await Promise.resolve();
      if (resolvePost) {
        resolvePost({
          data: {
            success: true,
            accessToken: freshToken,
            user: nonDemoUser,
          },
        });
      }
    });

    const [restored, refreshed] = await Promise.all([pRestore, pRefresh]);

    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(typeof refreshed).toBe("string");
    expect(refreshed).toBe(freshToken);
    expect(restored).toEqual({ accessToken: freshToken, user: nonDemoUser });
    expect(getAccessToken()).toBe(freshToken);
  });

  test("2. Boot restoration + Axios 401 retry attaches Bearer string once and logs out cleanly on explicit 401", async () => {
    const nonDemoUser = { _id: "65f1234567890abcdef12345", username: "tester" };
    localStorage.setItem("chat-user", JSON.stringify(nonDemoUser));
    const store = createTestStore(nonDemoUser);
    const testAxios = axios.create();
    const cleanup = setupAxiosAuth(testAxios, store);

    const oldToken = makeFakeJwt(900);
    const rotatedToken = makeFakeJwt(900);

    setAccessToken(oldToken);

    let apiCallCount = 0;
    testAxios.defaults.adapter = async (config) => {
      apiCallCount += 1;
      if (apiCallCount === 1) {
        const err = new Error("Unauthorized");
        err.config = config;
        err.response = { status: 401, data: { message: "Session revoked" } };
        throw err;
      }
      expect(config.headers.Authorization).toBe(`Bearer ${rotatedToken}`);
      expect(config.headers.Authorization).not.toContain("[object Object]");
      return { status: 200, data: { ok: true }, headers: {}, config };
    };

    const postSpy = jest.spyOn(axios, "post").mockResolvedValueOnce({
      data: { success: true, accessToken: rotatedToken, user: nonDemoUser },
    });

    const res = await testAxios.get("/api/v1/user/me");
    expect(res.data).toEqual({ ok: true });
    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(apiCallCount).toBe(2);

    // Next: simulate boot restore 401 explicit rejection -> must clear auth WITHOUT duplicate /refresh
    clearAccessToken({ broadcast: false });
    postSpy.mockRejectedValueOnce(
      Object.assign(new Error("Expired"), { response: { status: 401 } })
    );

    await expect(testAxios.get("/api/v1/user/")).rejects.toThrow("Expired");
    expect(postSpy).toHaveBeenCalledTimes(2); // 1 prior + 1 failed boot restore (NO duplicate!)
    expect(store.getState().user.authUser).toBeNull();
    expect(localStorage.getItem("chat-user")).toBeNull();

    cleanup();
  });

  test("3. Transient 502/503/504 or offline network errors preserve authUser session without forcing logout", async () => {
    const nonDemoUser = { _id: "65f1234567890abcdef12345", username: "tester" };
    localStorage.setItem("chat-user", JSON.stringify(nonDemoUser));
    const store = createTestStore(nonDemoUser);
    const testAxios = axios.create();
    const cleanup = setupAxiosAuth(testAxios, store);

    jest
      .spyOn(axios, "post")
      .mockRejectedValueOnce(
        Object.assign(new Error("Bad Gateway"), { response: { status: 502 } })
      );

    await expect(testAxios.get("/api/v1/user/")).rejects.toThrow("Bad Gateway");

    // Session must remain intact during temporary backend outage!
    expect(store.getState().user.authUser).toEqual(nonDemoUser);
    expect(localStorage.getItem("chat-user")).not.toBeNull();

    cleanup();
  });

  test("4. Socket.IO caps consecutive auth refresh retries at 2, resets on connect, and ignores transient network errors", async () => {
    const nonDemoUser = { _id: "65f1234567890abcdef12345", username: "tester" };
    localStorage.setItem("chat-user", JSON.stringify(nonDemoUser));
    const store = createTestStore(nonDemoUser);
    const validToken = makeFakeJwt(900);
    setAccessToken(validToken);

    const postSpy = jest.spyOn(axios, "post").mockResolvedValue({
      data: { success: true, accessToken: validToken, user: nonDemoUser },
    });

    render(
      <Provider store={store}>
        <App />
      </Provider>
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(mockSocketInstance).not.toBeNull();

    // Non-auth network error ("xhr poll error") must NOT consume auth retry or call /refresh
    await act(async () => {
      await mockSocketListeners.connect_error(new Error("xhr poll error"));
    });
    expect(postSpy).toHaveBeenCalledTimes(0);

    // Auth error #1 -> refreshes (1)
    await act(async () => {
      await mockSocketListeners.connect_error(new Error("Authentication error: invalid"));
    });
    expect(postSpy).toHaveBeenCalledTimes(1);

    // Successful connect resets retry counter back to 0!
    act(() => {
      mockSocketListeners.connect();
    });

    // Two consecutive auth errors (#1, #2) trigger refreshes (total 3), 3rd auth error stops & logs out
    await act(async () => {
      await mockSocketListeners.connect_error(new Error("Authentication error: expired"));
    });
    await act(async () => {
      await mockSocketListeners.connect_error(new Error("Authentication error: expired"));
    });
    expect(postSpy).toHaveBeenCalledTimes(3);
    expect(store.getState().user.authUser).toEqual(nonDemoUser);

    await act(async () => {
      await mockSocketListeners.connect_error(new Error("Authentication error: expired"));
    });
    expect(postSpy).toHaveBeenCalledTimes(3); // Did NOT trigger a 4th refresh!
    expect(store.getState().user.authUser).toBeNull();
    expect(mockSocketInstance.disconnect).toHaveBeenCalled();
  });
});
