import mongoose from 'mongoose';

const messageModel = new mongoose.Schema({
  senderId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true 
  },
  receiverId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: false,
    default: null
  },
  groupId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Group',
    default: null
  },
  message: {
    type: String,
    default: ""
  },
  image: {
    type: String,
    default: null
  },
  audio: {
    type: String,
    default: null
  },
  audioDuration: {
    type: Number,
    default: 0
  },
  file: {
    url: { type: String, default: "" },
    name: { type: String, default: "" },
    size: { type: Number, default: 0 },
    mimeType: { type: String, default: "" },
  },
  reactions: [
    {
      user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
      emoji: {
        type: String,
        default: "👍",
      },
    }
  ],
  poll: {
    question: { type: String, default: "" },
    options: [
      {
        text: { type: String, default: "" },
        votes: [
          {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
          }
        ],
      }
    ],
  },
  isSystem: {
    type: Boolean,
    default: false,
  },
  delivered: {
    type: Boolean,
    default: false
  },
  seen: {
    type: Boolean,
    default: false
  },
  replyTo: {
    messageId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Message',
      default: null,
    },
    senderName: {
      type: String,
      default: "",
    },
    message: {
      type: String,
      default: "",
    },
    image: {
      type: String,
      default: null,
    },
  },
  clientMessageId: {
    type: String,
    default: null,
  },
  editedAt: {
    type: Date,
    default: null,
  },
  deletedAt: {
    type: Date,
    default: null,
  },
  deletedFor: [
    {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    }
  ]
}, { timestamps: true });

messageModel.index({ senderId: 1, receiverId: 1, createdAt: -1, _id: -1 });
messageModel.index({ groupId: 1, createdAt: -1, _id: -1 });
messageModel.index(
  { receiverId: 1, delivered: 1 },
  { partialFilterExpression: { delivered: false } }
);
messageModel.index(
  { receiverId: 1, senderId: 1, seen: 1 },
  { partialFilterExpression: { seen: false } }
);
messageModel.index(
  { senderId: 1, clientMessageId: 1 },
  { unique: true, partialFilterExpression: { clientMessageId: { $type: "string" } } }
);

export const Message = mongoose.model('Message', messageModel);