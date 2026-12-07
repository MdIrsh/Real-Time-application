import mongoose from "mongoose";
const conversationMode=new mongoose.Schema({
  pairKey:{
    type:String,
    unique:true,
    sparse:true,
  },
  participants:[{
    type:mongoose.Schema.Types.ObjectId,
    ref:'User',
    required:true
  }],
  messages:[{
    type:mongoose.Schema.Types.ObjectId,
    ref:'Message',
    
  }]
},{timestamps:true});

conversationMode.index({ participants: 1 });

export const Conversation = mongoose.model("Conversation", conversationMode);