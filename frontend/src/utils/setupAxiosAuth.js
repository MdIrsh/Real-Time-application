import { setAuthUser, setSelectedUser } from "../redux/userSlice";
import {
  clearAccessToken,
  getAccessToken,
  hasStoredNonDemoUser,
  isAccessTokenExpiredOrExpiring,
  isExplicitAuthRejection,
  refreshAccessToken,
  restoreSession,
} from "./authTokenStore";

export const isAuthPublicOrRefreshUrl = (url = "") =>
  /\/api\/v1\/user\/(login|register|refresh|logout)(\?|$)/.test(String(url));

const clearReduxAuthSession = (reduxStore) => {
  clearAccessToken({ broadcast: true });
  reduxStore.dispatch(setAuthUser(null));
  reduxStore.dispatch(setSelectedUser(null));
};

export const setupAxiosAuth = (axiosInstance, reduxStore) => {
  axiosInstance.defaults.withCredentials = true;
  axiosInstance.defaults.headers.common["X-Requested-With"] = "XMLHttpRequest";

  const reqInterceptorId = axiosInstance.interceptors.request.use(
    async (config) => {
      config.headers = config.headers || {};
      if (!config.headers["X-Requested-With"]) {
        config.headers["X-Requested-With"] = "XMLHttpRequest";
      }

      if (config._skipAuthInterceptor || isAuthPublicOrRefreshUrl(config.url)) {
        const token = getAccessToken();
        if (
          typeof token === "string" &&
          token &&
          String(config.url || "").includes("/api/v1/user/logout")
        ) {
          config.headers.Authorization = `Bearer ${token}`;
        }
        return config;
      }

      const activeAuthUser = reduxStore.getState()?.user?.authUser;
      if (activeAuthUser?._id === "demo-user-me") {
        return config;
      }

      if (hasStoredNonDemoUser() && (!getAccessToken() || isAccessTokenExpiredOrExpiring())) {
        try {
          await restoreSession();
        } catch (restoreErr) {
          restoreErr._handledByBootRestore = true;
          if (isExplicitAuthRejection(restoreErr)) {
            clearReduxAuthSession(reduxStore);
          }
          // Abort the queued API request cleanly without triggering a duplicate /refresh
          return Promise.reject(restoreErr);
        }
      }

      const token = getAccessToken();
      if (typeof token === "string" && token) {
        config.headers.Authorization = `Bearer ${token}`;
      }
      return config;
    },
    (error) => Promise.reject(error)
  );

  const resInterceptorId = axiosInstance.interceptors.response.use(
    (response) => response,
    async (error) => {
      if (error?._handledByBootRestore) {
        return Promise.reject(error);
      }

      const originalRequest = error?.config;
      if (
        error?.response?.status === 401 &&
        originalRequest &&
        !originalRequest._retry &&
        !originalRequest._skipAuthInterceptor &&
        !isAuthPublicOrRefreshUrl(originalRequest.url)
      ) {
        const activeAuthUser = reduxStore.getState()?.user?.authUser;
        if (activeAuthUser?._id === "demo-user-me" || !hasStoredNonDemoUser()) {
          return Promise.reject(error);
        }

        originalRequest._retry = true;
        try {
          const newToken = await refreshAccessToken({ force: true });
          if (typeof newToken === "string" && newToken) {
            originalRequest.headers = originalRequest.headers || {};
            originalRequest.headers.Authorization = `Bearer ${newToken}`;
            return axiosInstance(originalRequest);
          }
        } catch (refreshErr) {
          // Only force logout on explicit 401/403 session rejection; preserve session on 502/503/504/network outages
          if (isExplicitAuthRejection(refreshErr)) {
            clearReduxAuthSession(reduxStore);
          }
          return Promise.reject(refreshErr);
        }
      }
      return Promise.reject(error);
    }
  );

  return () => {
    axiosInstance.interceptors.request.eject(reqInterceptorId);
    axiosInstance.interceptors.response.eject(resInterceptorId);
  };
};
