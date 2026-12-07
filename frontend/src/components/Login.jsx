import React, { useState } from "react";
import { Link,useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import axios from "axios";
import {useDispatch} from "react-redux"
import { setAuthUser } from "../redux/userSlice";
import { BASE_URL } from "../config/api";
import { setAccessToken } from "../utils/authTokenStore";
import { IoEyeOutline, IoEyeOffOutline } from "react-icons/io5";

const Login = () => {
  const [user, setUser] = useState({
    username: "",
    password: "",
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const onSubmitHandler = async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    setFormError("");
    setIsSubmitting(true);
    try {
      const res = await axios.post(
        `${BASE_URL}/api/v1/user/login`,
        user,
        {
          headers: {
            "Content-Type": "application/json",
          },
          withCredentials: true,
        }
      );
      if (res.data?.accessToken) {
        setAccessToken(res.data.accessToken, {
          broadcastUser: res.data,
          broadcast: true,
        });
      }
      dispatch(setAuthUser(res.data));
      setUser({
        username: "",
        password: "",
      });
      toast.success("Login successful!");
      navigate("/");
    } catch (error) {
      const msg =
        error?.response?.data?.message ||
        "Unable to sign in. Check credentials or use Explore Demo Account.";
      setFormError(msg);
      toast.error(msg);
      console.log(error);
    } finally {
      setIsSubmitting(false);
    }
  };

  const demoLoginHandler = () => {
    const demoUser = {
      _id: "demo-user-me",
      fullName: "Md Irshad",
      username: "mdirshad",
      gender: "male",
      profilePhoto: ""
    };
    dispatch(setAuthUser(demoUser));
    toast.success("Welcome, Md Irshad (Demo Mode)!");
    navigate("/");
  };

  return (
    <div data-theme="light" className="min-h-[100dvh] w-full overflow-y-auto flex items-center justify-center bg-[#f0f2f5] p-4 py-6">
      <div className="w-full max-w-md p-6 sm:p-8 rounded-2xl shadow-xl bg-white border border-gray-200/80">
        <div className="flex flex-col items-center mb-6">
          <img
            src="/irshad_3d_signature_transparent.png"
            alt="Irshad 3D Signature"
            className="h-14 w-auto object-contain filter drop-shadow-[0_0_12px_rgba(234,179,8,0.5)] mb-2"
          />
          <div className="flex items-center justify-center gap-1.5 mb-1">
            <span className="text-3d-official text-xl sm:text-2xl font-bold tracking-wide">
              Official Messenger
            </span>
            <span className="badge-3d-verified inline-flex items-center justify-center w-4 h-4 rounded-full text-white text-[8px] font-black shrink-0">
              ✓
            </span>
          </div>
          <p className="text-xs text-gray-500">Sign in to your private real-time messenger</p>
        </div>
        <form onSubmit={onSubmitHandler} className="space-y-4">
          {formError && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700"
            >
              {formError}
            </div>
          )}
          <div>
            <label
              htmlFor="login-username"
              className="block text-xs font-semibold text-gray-700 mb-1"
            >
              Username
            </label>
            <input
              id="login-username"
              value={user.username}
              onChange={(e) => {
                if (formError) setFormError("");
                setUser({ ...user, username: e.target.value });
              }}
              className="w-full px-3.5 py-2.5 rounded-lg border border-gray-300 !bg-white !text-[#111b21] text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 transition-all"
              type="text"
              autoComplete="username"
              placeholder="Enter your username"
              required
            />
          </div>
          <div>
            <label
              htmlFor="login-password"
              className="block text-xs font-semibold text-gray-700 mb-1"
            >
              Password
            </label>
            <div className="relative">
              <input
                id="login-password"
                value={user.password}
                onChange={(e) => {
                  if (formError) setFormError("");
                  setUser({ ...user, password: e.target.value });
                }}
                className="w-full pl-3.5 pr-10 py-2.5 rounded-lg border border-gray-300 !bg-white !text-[#111b21] text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 transition-all"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                placeholder="Enter your password"
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-gray-500 hover:text-gray-700 transition-colors cursor-pointer"
              >
                {showPassword ? <IoEyeOffOutline size={18} /> : <IoEyeOutline size={18} />}
              </button>
            </div>
          </div>
          <p className="text-center text-xs text-gray-600 pt-1">
            Don't have an account?{" "}
            <Link to="/signup" className="text-emerald-600 font-semibold hover:underline">
              Signup
            </Link>
          </p>
          <div>
            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-2.5 rounded-lg bg-[#00a884] hover:bg-[#008f6f] disabled:opacity-60 disabled:cursor-not-allowed active:scale-98 text-white font-medium text-sm shadow-md transition-all flex items-center justify-center gap-2"
            >
              {isSubmitting && (
                <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
              )}
              <span>{isSubmitting ? "Signing in..." : "Login"}</span>
            </button>
          </div>

          <div className="relative flex items-center justify-center my-2 pt-1">
            <div className="border-t border-gray-200 w-full"></div>
            <span className="bg-white px-2 text-xs text-gray-400">or</span>
            <div className="border-t border-gray-200 w-full"></div>
          </div>

          <div>
            <button
              type="button"
              onClick={demoLoginHandler}
              className="w-full py-2.5 rounded-lg border border-emerald-500/80 text-emerald-700 bg-emerald-50/60 hover:bg-emerald-100 active:scale-98 font-semibold text-sm transition-all flex items-center justify-center gap-2 shadow-xs"
            >
              <span>🚀</span>
              <span>Explore Demo Account (Instant Access)</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default Login;
