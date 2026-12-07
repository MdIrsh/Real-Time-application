import express from "express";
import isAuthenticated from "../middleware/isAuthenticated.js";
import { messageCreateLimiter, uploadLimiter } from "../middleware/rateLimiter.js";
import { validateRequest } from "../middleware/validateRequest.js";
import {
  addGroupMembersSchema,
  createGroupSchema,
  getGroupMessagesSchema,
  groupIdOnlySchema,
  pinGroupMessageSchema,
  removeGroupMemberSchema,
  renameGroupSchema,
  sendGroupMessageSchema,
  updateGroupAvatarSchema,
} from "../middleware/validationSchemas.js";
import {
  createGroup,
  getMyGroups,
  getGroupMessages,
  sendGroupMessage,
  addGroupMembers,
  leaveGroup,
  updateGroupAvatar,
  pinGroupMessage,
  renameGroup,
  removeGroupMember,
} from "../controllers/groupController.js";

const router = express.Router();

router.post("/create", isAuthenticated, validateRequest(createGroupSchema), createGroup);
router.get("/all", isAuthenticated, getMyGroups);
router.get(
  "/messages/:groupId",
  isAuthenticated,
  validateRequest(getGroupMessagesSchema),
  getGroupMessages
);
router.post(
  "/send/:groupId",
  isAuthenticated,
  messageCreateLimiter,
  validateRequest(sendGroupMessageSchema),
  sendGroupMessage
);
router.post(
  "/add-members/:groupId",
  isAuthenticated,
  validateRequest(addGroupMembersSchema),
  addGroupMembers
);
router.post(
  "/leave/:groupId",
  isAuthenticated,
  validateRequest(groupIdOnlySchema),
  leaveGroup
);
router.post(
  "/update-avatar/:groupId",
  isAuthenticated,
  uploadLimiter,
  validateRequest(updateGroupAvatarSchema),
  updateGroupAvatar
);
router.put(
  "/pin/:groupId",
  isAuthenticated,
  validateRequest(pinGroupMessageSchema),
  pinGroupMessage
);
router.put(
  "/rename/:groupId",
  isAuthenticated,
  validateRequest(renameGroupSchema),
  renameGroup
);
router.post(
  "/remove-member/:groupId",
  isAuthenticated,
  validateRequest(removeGroupMemberSchema),
  removeGroupMember
);

export default router;
