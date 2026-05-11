const { Schema, model } = require("mongoose");

const meetingSchema = new Schema(
  {
    roomId: { type: String, required: true, unique: true },
    title: { type: String, default: "Meeting" },
    hostId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    hostName: { type: String, required: true },
    participants: [
      {
        userId: { type: Schema.Types.ObjectId, ref: "User" },
        name: { type: String },
        joinedAt: { type: Date, default: Date.now },
        leftAt: { type: Date },
      },
    ],
    startedAt: { type: Date, default: Date.now },
    endedAt: { type: Date },
    duration: { type: Number }, // in minutes
    status: { type: String, enum: ["active", "ended"], default: "active" },
  },
  { timestamps: true }
);

const Meeting = model("Meeting", meetingSchema);
module.exports = Meeting;
