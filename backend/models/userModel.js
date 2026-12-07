import mongoose from "mongoose";

const sessionSubSchema = new mongoose.Schema(
  {
    sessionId: { type: String, required: true },
    familyId: { type: String, required: true },
    tokenHash: { type: String, required: true },
    graceValidHashes: { type: [String], default: [] },
    prevTokenHash: { type: String, default: null },
    prevRotatedAt: { type: Date, default: null },
    deviceHint: { type: String, default: "" },
    createdAt: { type: Date, default: Date.now },
    lastUsedAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true },
  },
  { _id: false }
);

const userModel=new mongoose.Schema({
  fullName:{
    type: String,
    required: true
  },
  username:{
    type: String,
    required: true,
    unique: true
  },
  password:{
    type: String,
    required: true
  },
  profilePhoto:{
    type: String,
    default: ""
  },
  gender:{
    type: String,
    enum:["male", "female"],
    required: true
  },
  userStatus:{
    type: String,
    enum: ["Online", "Away", "Offline"],
    default: "Online"
  },
  friends:[{
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    default: []
  }],
  tokenVersion: {
    type: Number,
    default: 0
  },
  sessions: {
    type: [sessionSubSchema],
    default: []
  }
},{
  timestamps:true,
  toJSON: {
    transform: (_doc, ret) => {
      delete ret.password;
      delete ret.sessions;
      delete ret.tokenVersion;
      return ret;
    }
  }
});

// Ensure any direct password change immediately invalidates all prior access & refresh sessions
userModel.pre("save", function () {
  if (!this.isNew && this.isModified("password")) {
    this.tokenVersion = Number(this.tokenVersion ?? 0) + 1;
    this.sessions = [];
  }
});

userModel.index({ "sessions.sessionId": 1 });
userModel.index({ "sessions.expiresAt": 1 });
userModel.index({ friends: 1 });

export const User=mongoose.model("User", userModel);