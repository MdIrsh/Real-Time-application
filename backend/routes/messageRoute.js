import express from "express";
import {
  getMessage,
  sendMessage,
  markAsSeen,
  reactToMessage,
  voteOnPoll,
  editMessage,
  deleteMessage,
} from "../controllers/messageController.js";
import isAuthenticated from "../middleware/isAuthenticated.js";
import { messageCreateLimiter } from "../middleware/rateLimiter.js";
import { validateRequest } from "../middleware/validateRequest.js";
import {
  deleteMessageSchema,
  editMessageSchema,
  getMessagesSchema,
  markSeenSchema,
  reactMessageSchema,
  sendMessageSchema,
  votePollSchema,
} from "../middleware/validationSchemas.js";

const router = express.Router();

router
  .route("/send/:id")
  .post(isAuthenticated, messageCreateLimiter, validateRequest(sendMessageSchema), sendMessage);
router.route("/:id").get(isAuthenticated, validateRequest(getMessagesSchema), getMessage);
router
  .route("/mark-seen/:id")
  .put(isAuthenticated, messageCreateLimiter, validateRequest(markSeenSchema), markAsSeen);
router
  .route("/react/:messageId")
  .put(isAuthenticated, messageCreateLimiter, validateRequest(reactMessageSchema), reactToMessage);
router
  .route("/poll/vote/:messageId")
  .put(isAuthenticated, messageCreateLimiter, validateRequest(votePollSchema), voteOnPoll);
router
  .route("/edit/:messageId")
  .put(isAuthenticated, messageCreateLimiter, validateRequest(editMessageSchema), editMessage);
router
  .route("/:messageId")
  .delete(isAuthenticated, messageCreateLimiter, validateRequest(deleteMessageSchema), deleteMessage);

export default router;
