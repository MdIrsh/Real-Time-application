import { SAFE_MEDIA_URL_OR_DATA_URI } from "./validateRequest.js";

const safeOptionalMedia = (maxLen) => ({
  type: "string",
  optional: true,
  nullable: true,
  maxLen,
  refine: (v) => SAFE_MEDIA_URL_OR_DATA_URI(v, { allowEmpty: true }),
  refineMessage: "Unsupported or unsafe media URI format",
});

export const registerSchema = {
  body: {
    allowUnknown: false,
    shape: {
      fullName: { type: "string", trim: true, minLen: 1, maxLen: 80, required: true },
      username: {
        type: "string",
        trim: true,
        minLen: 3,
        maxLen: 32,
        pattern: /^[a-zA-Z0-9._-]+$/,
        required: true,
      },
      password: { type: "string", minLen: 6, maxLen: 128, required: true },
      confirmPassword: { type: "string", minLen: 6, maxLen: 128, required: true },
      gender: { type: "string", enum: ["male", "female"], required: true },
      profilePhoto: safeOptionalMedia(5 * 1024 * 1024),
    },
  },
};

export const loginSchema = {
  body: {
    allowUnknown: false,
    shape: {
      username: { type: "string", trim: true, minLen: 1, maxLen: 64, required: true },
      password: { type: "string", minLen: 1, maxLen: 128, required: true },
    },
  },
};

export const profileUpdateSchema = {
  body: {
    allowUnknown: false,
    shape: {
      profilePhoto: safeOptionalMedia(5 * 1024 * 1024),
      fullName: { type: "string", trim: true, minLen: 1, maxLen: 80, optional: true },
    },
  },
};

export const userStatusSchema = {
  body: {
    allowUnknown: false,
    shape: {
      userStatus: { type: "string", enum: ["Online", "Away", "Offline"], required: true },
    },
  },
};

export const searchUsersSchema = {
  query: {
    allowUnknown: false,
    shape: {
      query: { type: "string", trim: true, maxLen: 64, optional: true },
      _t: { type: "string", maxLen: 32, optional: true },
    },
  },
};

export const paramIdSchema = {
  params: {
    shape: {
      id: { type: "objectId", required: true },
    },
  },
  body: { allowUnknown: false, shape: {} },
};

export const paramRequestIdSchema = {
  params: {
    shape: {
      requestId: { type: "objectId", required: true },
    },
  },
  body: { allowUnknown: false, shape: {} },
};

const messageBodyShape = {
  allowUnknown: false,
  shape: {
    message: { type: "string", maxLen: 5000, optional: true },
    image: safeOptionalMedia(15 * 1024 * 1024),
    audio: safeOptionalMedia(15 * 1024 * 1024),
    audioDuration: { type: "number", coerce: true, min: 0, max: 3600, optional: true },
    file: {
      type: "object",
      optional: true,
      nullable: true,
      allowUnknown: false,
      shape: {
        url: {
          type: "string",
          maxLen: 20 * 1024 * 1024,
          required: true,
          refine: (v) => SAFE_MEDIA_URL_OR_DATA_URI(v, { allowEmpty: false }),
          refineMessage: "Unsupported or unsafe file URI",
        },
        name: { type: "string", trim: true, minLen: 1, maxLen: 255, required: true },
        size: { type: "number", coerce: true, min: 0, max: 20 * 1024 * 1024, optional: true },
        mimeType: { type: "string", maxLen: 128, optional: true },
      },
    },
    poll: {
      type: "object",
      optional: true,
      nullable: true,
      allowUnknown: false,
      shape: {
        question: { type: "string", trim: true, minLen: 1, maxLen: 300, required: true },
        options: {
          type: "array",
          minItems: 2,
          maxItems: 10,
          required: true,
          of: {
            type: "object",
            allowUnknown: false,
            shape: {
              text: { type: "string", trim: true, minLen: 1, maxLen: 120, required: true },
              votes: { type: "array", optional: true },
            },
          },
        },
      },
    },
    replyTo: {
      type: "object",
      optional: true,
      nullable: true,
      allowUnknown: true,
      shape: {
        _id: { type: "string", maxLen: 64, optional: true },
        messageId: { type: "objectId", optional: true, nullable: true },
        senderName: { type: "string", maxLen: 100, optional: true },
        message: { type: "string", maxLen: 2000, optional: true },
        image: safeOptionalMedia(5 * 1024 * 1024),
      },
    },
    clientMessageId: { type: "string", trim: true, maxLen: 64, optional: true, nullable: true },
  },
};

export const editMessageSchema = {
  params: { shape: { messageId: { type: "objectId", required: true } } },
  body: {
    allowUnknown: false,
    shape: {
      message: { type: "string", trim: true, minLen: 1, maxLen: 5000, required: true },
    },
  },
};

export const deleteMessageSchema = {
  params: { shape: { messageId: { type: "objectId", required: true } } },
  body: {
    allowUnknown: false,
    shape: {
      scope: { type: "string", enum: ["me", "everyone"], optional: true },
    },
  },
  query: {
    allowUnknown: false,
    shape: {
      scope: { type: "string", enum: ["me", "everyone"], optional: true },
    },
  },
};

export const sendMessageSchema = {
  params: { shape: { id: { type: "objectId", required: true } } },
  body: messageBodyShape,
};

export const getMessagesSchema = {
  params: { shape: { id: { type: "objectId", required: true } } },
  query: {
    allowUnknown: false,
    shape: {
      limit: { type: "number", coerce: true, int: true, min: 1, max: 100, optional: true },
      before: { type: "string", trim: true, maxLen: 64, optional: true },
      paginated: { type: "boolean", coerce: true, optional: true },
      _t: { type: "string", maxLen: 32, optional: true },
    },
  },
};

export const markSeenSchema = {
  params: { shape: { id: { type: "objectId", required: true } } },
  body: { allowUnknown: false, shape: {} },
};

export const reactMessageSchema = {
  params: { shape: { messageId: { type: "objectId", required: true } } },
  body: {
    allowUnknown: false,
    shape: {
      emoji: { type: "string", trim: true, minLen: 1, maxLen: 16, optional: true },
    },
  },
};

export const votePollSchema = {
  params: { shape: { messageId: { type: "objectId", required: true } } },
  body: {
    allowUnknown: false,
    shape: {
      optionIndex: { type: "number", int: true, min: 0, max: 20, required: true },
    },
  },
};

export const createGroupSchema = {
  body: {
    allowUnknown: false,
    shape: {
      name: { type: "string", trim: true, minLen: 1, maxLen: 80, required: true },
      description: { type: "string", trim: true, maxLen: 300, optional: true },
      participants: { type: "array", minItems: 1, maxItems: 50, required: true },
      groupAvatar: {
        type: "string",
        optional: true,
        maxLen: 5 * 1024 * 1024,
        refine: (v) =>
          !v ||
          v.length <= 16 ||
          SAFE_MEDIA_URL_OR_DATA_URI(v, { allowEmpty: true }),
        refineMessage: "Invalid group avatar format",
      },
      category: {
        type: "string",
        enum: ["General", "Work", "Team"],
        optional: true,
      },
    },
  },
};

export const getGroupMessagesSchema = {
  params: { shape: { groupId: { type: "objectId", required: true } } },
  query: {
    allowUnknown: false,
    shape: {
      limit: { type: "number", coerce: true, int: true, min: 1, max: 100, optional: true },
      before: { type: "string", trim: true, maxLen: 64, optional: true },
      _t: { type: "string", maxLen: 32, optional: true },
    },
  },
};

export const sendGroupMessageSchema = {
  params: { shape: { groupId: { type: "objectId", required: true } } },
  body: messageBodyShape,
};

export const addGroupMembersSchema = {
  params: { shape: { groupId: { type: "objectId", required: true } } },
  body: {
    allowUnknown: false,
    shape: {
      memberIds: { type: "array", minItems: 1, maxItems: 50, required: true },
    },
  },
};

export const renameGroupSchema = {
  params: { shape: { groupId: { type: "objectId", required: true } } },
  body: {
    allowUnknown: false,
    shape: {
      name: { type: "string", trim: true, minLen: 1, maxLen: 80, required: true },
      description: { type: "string", trim: true, maxLen: 300, optional: true },
    },
  },
};

export const removeGroupMemberSchema = {
  params: { shape: { groupId: { type: "objectId", required: true } } },
  body: {
    allowUnknown: false,
    shape: {
      memberId: { type: "objectId", required: true },
    },
  },
};

export const groupIdOnlySchema = {
  params: { shape: { groupId: { type: "objectId", required: true } } },
  body: { allowUnknown: false, shape: {} },
};

export const updateGroupAvatarSchema = {
  params: { shape: { groupId: { type: "objectId", required: true } } },
  body: {
    allowUnknown: false,
    shape: {
      groupAvatar: {
        type: "string",
        trim: true,
        minLen: 1,
        maxLen: 5 * 1024 * 1024,
        required: true,
        refine: (v) =>
          v.length <= 16 || SAFE_MEDIA_URL_OR_DATA_URI(v, { allowEmpty: false }),
        refineMessage: "Unsupported or unsafe group avatar format",
      },
    },
  },
};

export const pinGroupMessageSchema = {
  params: { shape: { groupId: { type: "objectId", required: true } } },
  body: {
    allowUnknown: false,
    shape: {
      messageId: { type: "objectId", optional: true, nullable: true },
      text: { type: "string", maxLen: 500, optional: true },
      senderName: { type: "string", maxLen: 100, optional: true },
    },
  },
};

export const createStatusSchema = {
  body: {
    allowUnknown: false,
    shape: {
      mediaUrl: safeOptionalMedia(25 * 1024 * 1024),
      mediaType: { type: "string", enum: ["image", "video", "text"], optional: true },
      caption: { type: "string", maxLen: 1000, optional: true },
      bgColor: { type: "string", maxLen: 32, optional: true },
      song: {
        type: "object",
        optional: true,
        nullable: true,
        allowUnknown: false,
        shape: {
          title: { type: "string", maxLen: 200, optional: true },
          artist: { type: "string", maxLen: 200, optional: true },
          audioUrl: { type: "string", maxLen: 2048, optional: true },
          coverUrl: { type: "string", maxLen: 2048, optional: true },
        },
      },
    },
  },
};

export const statusIdOnlySchema = {
  params: { shape: { statusId: { type: "objectId", required: true } } },
  body: { allowUnknown: false, shape: {} },
};

export const reactStatusSchema = {
  params: { shape: { statusId: { type: "objectId", required: true } } },
  body: {
    allowUnknown: false,
    shape: {
      emoji: { type: "string", trim: true, minLen: 1, maxLen: 16, optional: true },
    },
  },
};

export const searchSongsSchema = {
  query: {
    allowUnknown: false,
    shape: {
      query: { type: "string", trim: true, maxLen: 100, optional: true },
    },
  },
};

export const streamAudioSchema = {
  query: {
    allowUnknown: false,
    shape: {
      url: { type: "string", trim: true, minLen: 1, maxLen: 2048, required: true },
    },
  },
};

export const getAllReelsSchema = {
  query: {
    allowUnknown: false,
    shape: {
      limit: { type: "number", coerce: true, int: true, min: 1, max: 100, optional: true },
      page: { type: "number", coerce: true, int: true, min: 1, max: 100, optional: true },
      _t: { type: "string", maxLen: 32, optional: true },
    },
  },
};

export const createReelSchema = {
  body: {
    allowUnknown: false,
    shape: {
      videoUrl: {
        type: "string",
        trim: true,
        minLen: 1,
        maxLen: 35 * 1024 * 1024,
        required: true,
        refine: (v) => SAFE_MEDIA_URL_OR_DATA_URI(v, { allowEmpty: false }),
        refineMessage: "Unsupported or unsafe video URI",
      },
      audioUrl: { type: "string", maxLen: 2048, optional: true },
      caption: { type: "string", maxLen: 1000, optional: true },
      musicTitle: { type: "string", maxLen: 200, optional: true },
      musicCover: { type: "string", maxLen: 2048, optional: true },
    },
  },
};

export const reelIdOnlySchema = {
  params: { shape: { reelId: { type: "objectId", required: true } } },
  body: { allowUnknown: false, shape: {} },
};

export const addReelCommentSchema = {
  params: { shape: { reelId: { type: "objectId", required: true } } },
  body: {
    allowUnknown: false,
    shape: {
      text: { type: "string", trim: true, minLen: 1, maxLen: 500, required: true },
    },
  },
};
