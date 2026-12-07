import mongoose from "mongoose";

const friendRequestSchema = new mongoose.Schema(
  {
    sender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    receiver: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    status: {
      type: String,
      enum: ["pending", "accepted", "rejected"],
      default: "pending",
    },
  },
  { timestamps: true }
);

// Partial unique index enforces at most one pending request per sender->receiver while indexing lookups cleanly
friendRequestSchema.index(
  { sender: 1, receiver: 1 },
  {
    name: "uniq_pending_sender_receiver",
    unique: true,
    partialFilterExpression: { status: "pending" },
  }
);
friendRequestSchema.index({ receiver: 1, status: 1 });

export const FriendRequest = mongoose.model("FriendRequest", friendRequestSchema);
