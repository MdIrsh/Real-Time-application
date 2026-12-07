import express from "express";
import {
  getAllReels,
  createReel,
  toggleLikeReel,
  addComment,
  shareReel,
} from "../controllers/reelController.js";
import isAuthenticated from "../middleware/isAuthenticated.js";
import { messageCreateLimiter, uploadLimiter } from "../middleware/rateLimiter.js";
import { validateRequest } from "../middleware/validateRequest.js";
import {
  addReelCommentSchema,
  createReelSchema,
  getAllReelsSchema,
  reelIdOnlySchema,
} from "../middleware/validationSchemas.js";

const router = express.Router();

router.route("/all").get(isAuthenticated, validateRequest(getAllReelsSchema), getAllReels);
router.route("/create").post(isAuthenticated, uploadLimiter, validateRequest(createReelSchema), createReel);
router
  .route("/like/:reelId")
  .put(isAuthenticated, messageCreateLimiter, validateRequest(reelIdOnlySchema), toggleLikeReel);
router
  .route("/comment/:reelId")
  .post(isAuthenticated, messageCreateLimiter, validateRequest(addReelCommentSchema), addComment);
router
  .route("/share/:reelId")
  .put(isAuthenticated, messageCreateLimiter, validateRequest(reelIdOnlySchema), shareReel);

export default router;
