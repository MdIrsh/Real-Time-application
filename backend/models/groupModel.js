import mongoose from "mongoose";

const groupSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      default: "",
    },
    groupAvatar: {
      type: String,
      default: "",
    },
    category: {
      type: String,
      enum: ["General", "Work", "Team"],
      default: "General",
    },
    pinnedMessage: {
      messageId: { type: mongoose.Schema.Types.ObjectId, ref: "Message", default: null },
      text: { type: String, default: "" },
      senderName: { type: String, default: "" },
    },
    admin: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    participants: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
    ],
    messages: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Message",
      },
    ],
    lastMessage: {
      text: { type: String, default: "" },
      senderName: { type: String, default: "" },
      senderId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      time: { type: Date, default: Date.now },
    },
  },
  { timestamps: true }
);

groupSchema.index({ participants: 1, updatedAt: -1 });
groupSchema.index({ admin: 1 });

export const Group = mongoose.model("Group", groupSchema);
