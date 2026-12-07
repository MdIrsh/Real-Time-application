import express from "express";
import {
  getOtherUsers,
  register,
  login,
  logout,
  logoutAll,
  refreshAccessToken,
  getMe,
  searchUsers,
  sendFriendRequest,
  acceptFriendRequest,
  rejectFriendRequest,
  cancelFriendRequest,
  getFriendRequests,
  updateProfilePhoto,
  resetProfilePhoto,
  updateUserStatus,
  getIceServersConfig,
} from "../controllers/userController.js";
import isAuthenticated from "../middleware/isAuthenticated.js";
import {
  friendRequestLimiter,
  loginLimiter,
  logoutLimiter,
  passwordOrRevokeLimiter,
  refreshLimiter,
  signupLimiter,
  uploadLimiter,
} from "../middleware/rateLimiter.js";
import { validateRequest } from "../middleware/validateRequest.js";
import {
  loginSchema,
  paramIdSchema,
  paramRequestIdSchema,
  profileUpdateSchema,
  registerSchema,
  searchUsersSchema,
  userStatusSchema,
} from "../middleware/validationSchemas.js";

const router = express.Router();

router.route("/register").post(signupLimiter, validateRequest(registerSchema), register);
router.route("/login").post(loginLimiter, validateRequest(loginSchema), login);
router.route("/refresh").post(refreshLimiter, refreshAccessToken);
router.route("/logout").post(logoutLimiter, logout);
router.route("/logout-all").post(isAuthenticated, passwordOrRevokeLimiter, logoutAll);
router.route("/me").get(isAuthenticated, getMe);
router.route("/ice-servers").get(isAuthenticated, getIceServersConfig);
router.route("/").get(isAuthenticated, getOtherUsers);

// Profile photo management routes
router
  .route("/profile/update-photo")
  .put(isAuthenticated, uploadLimiter, validateRequest(profileUpdateSchema), updateProfilePhoto);
router
  .route("/profile/reset-photo")
  .put(isAuthenticated, uploadLimiter, resetProfilePhoto);

// User presence status routes (Online, Away, Offline)
router
  .route("/profile/status")
  .put(isAuthenticated, validateRequest(userStatusSchema), updateUserStatus);
router
  .route("/status")
  .put(isAuthenticated, validateRequest(userStatusSchema), updateUserStatus);

// Friend Request System Routes
router
  .route("/search")
  .get(isAuthenticated, friendRequestLimiter, validateRequest(searchUsersSchema), searchUsers);
router.route("/requests").get(isAuthenticated, getFriendRequests);
router
  .route("/request/send/:id")
  .post(isAuthenticated, friendRequestLimiter, validateRequest(paramIdSchema), sendFriendRequest);
router
  .route("/request/accept/:requestId")
  .post(
    isAuthenticated,
    friendRequestLimiter,
    validateRequest(paramRequestIdSchema),
    acceptFriendRequest
  );
router
  .route("/request/reject/:requestId")
  .post(
    isAuthenticated,
    friendRequestLimiter,
    validateRequest(paramRequestIdSchema),
    rejectFriendRequest
  );
router
  .route("/request/cancel/:requestId")
  .post(
    isAuthenticated,
    friendRequestLimiter,
    validateRequest(paramRequestIdSchema),
    cancelFriendRequest
  );

export default router;
