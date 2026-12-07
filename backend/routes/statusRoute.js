import express from "express";
import isAuthenticated from "../middleware/isAuthenticated.js";
import { mediaProxyLimiter, uploadLimiter } from "../middleware/rateLimiter.js";
import { validateRequest } from "../middleware/validateRequest.js";
import {
  createStatusSchema,
  reactStatusSchema,
  searchSongsSchema,
  statusIdOnlySchema,
  streamAudioSchema,
} from "../middleware/validationSchemas.js";
import {
  getAllStatuses,
  createStatus,
  viewStatus,
  reactToStatus,
  deleteStatus,
  searchSongs,
  streamAudio,
} from "../controllers/statusController.js";

const router = express.Router();

router.get("/all", isAuthenticated, getAllStatuses);
router.get("/search-songs", mediaProxyLimiter, validateRequest(searchSongsSchema), searchSongs);
router.get("/stream-audio", mediaProxyLimiter, validateRequest(streamAudioSchema), streamAudio);
router.post("/create", isAuthenticated, uploadLimiter, validateRequest(createStatusSchema), createStatus);
router.put("/view/:statusId", isAuthenticated, validateRequest(statusIdOnlySchema), viewStatus);
router.put("/react/:statusId", isAuthenticated, validateRequest(reactStatusSchema), reactToStatus);
router.delete("/:statusId", isAuthenticated, validateRequest(statusIdOnlySchema), deleteStatus);

export default router;
