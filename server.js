// IMPORTS
require("dotenv").config();
const express = require("express");
const path = require("path");
const app = express();
const server = require("http").Server(app);
const io = require("socket.io")(server);
const { ExpressPeerServer } = require("peer");
const { connectMongoDB } = require("./connect");
const peerServer = ExpressPeerServer(server, { debug: true });
const staticRoute = require("./routes/staticRoute");
const userRoute = require("./routes/userRoute");
const meetingRoute = require("./routes/meetingRoute");
const cookieParser = require("cookie-parser");
const { checkForAuthenticationCookie } = require("./middlewares/authentication");
const Meeting = require("./model/meeting");

// connection to database
connectMongoDB(process.env.Mongo_URL).then(() => {
  console.log("MongoDB Connected");
});

// view engine
app.set("view engine", "ejs");
app.set("views", path.resolve("./views"));

// middlewares
app.use(express.static(path.resolve("public")));
app.use("/peerjs", peerServer);
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());
app.use(checkForAuthenticationCookie("token"));

// routes
app.use("/", staticRoute);
app.use("/user", userRoute);
app.use("/meeting", meetingRoute);

// track active rooms: roomId -> { hostPeerId, participants: Map<peerId, participantData> }
const activeRooms = new Map();

function broadcastParticipants(roomId) {
  if (!activeRooms.has(roomId)) return;
  const room = activeRooms.get(roomId);
  const list = Array.from(room.participants.values()).map(p => ({
    userId: p.userId,
    userName: p.userName,
    socketId: p.socketId,
    isMuted: p.isMuted || false,
    isVideoOff: p.isVideoOff || false,
    isHost: p.userId === room.hostPeerId,
  }));
  io.to(roomId).emit("participants-update", list);
}

// socket.io connections
io.on("connection", (socket) => {

  // ── JOIN ROOM ─────────────────────────────────────────────────────────
  socket.on("join-room", async (roomId, userId, userName) => {
    socket.join(roomId);
    socket.userId = userId;
    socket.userName = userName;
    socket.roomId = roomId;

    // Create room entry, first joiner becomes host
    if (!activeRooms.has(roomId)) {
      activeRooms.set(roomId, { hostPeerId: userId, participants: new Map() });
    }
    const room = activeRooms.get(roomId);
    room.participants.set(userId, {
      userId, userName, socketId: socket.id,
      isMuted: false, isVideoOff: false,
    });

    // Notify others (triggers video call setup on their side)
    socket.broadcast.to(roomId).emit("user-connected", userId, userName);
    // Notify everyone else to show join toast
    socket.broadcast.to(roomId).emit("user-joined-toast", userName);

    // Send updated participant list to everyone
    broadcastParticipants(roomId);

    // Update meeting in DB
    try {
      await Meeting.findOneAndUpdate(
        { roomId, status: "active" },
        { $addToSet: { participants: { userId: userId !== "guest" ? userId : null, name: userName, joinedAt: new Date() } } }
      );
    } catch (e) { /* silent */ }

    // ── CHAT ──────────────────────────────────────────────────────────────
    socket.on("message", (message, senderName) => {
      // Exclude sender — they already appended locally
      socket.broadcast.to(roomId).emit("createMessage", message, senderName || "User");
    });

    // ── MEDIA STATE CHANGE (mute/video toggle) ────────────────────────────
    socket.on("media-state-change", (type, value) => {
      if (!room.participants.has(userId)) return;
      const p = room.participants.get(userId);
      if (type === "audio") p.isMuted = value;
      if (type === "video") p.isVideoOff = value;
      // Tell everyone else to update this participant's tile icon
      socket.broadcast.to(roomId).emit("peer-media-update", userId, type, value);
      // Refresh participant list for sidebar
      broadcastParticipants(roomId);
    });

    // ── ADMIN: KICK USER ──────────────────────────────────────────────────
    socket.on("admin-kick", (targetPeerId) => {
      if (userId !== room.hostPeerId) return; // host-only
      const target = room.participants.get(targetPeerId);
      if (!target) return;
      // Tell the kicked user to leave
      io.to(target.socketId).emit("you-were-kicked", "You were removed from the meeting by the host.");
    });

    // ── ADMIN: FORCE MUTE ─────────────────────────────────────────────────
    socket.on("admin-force-mute", (targetPeerId) => {
      if (userId !== room.hostPeerId) return;
      const target = room.participants.get(targetPeerId);
      if (!target) return;
      io.to(target.socketId).emit("force-mute");
    });

    // ── ADMIN: FORCE VIDEO OFF ─────────────────────────────────────────────
    socket.on("admin-force-video-off", (targetPeerId) => {
      if (userId !== room.hostPeerId) return;
      const target = room.participants.get(targetPeerId);
      if (!target) return;
      io.to(target.socketId).emit("force-video-off");
    });

    // ── DISCONNECT ────────────────────────────────────────────────────────
    socket.on("disconnect", async () => {
      await _removeParticipant(roomId, userId);
    });
  });

  // ── EXPLICIT LEAVE (Leave button / navigation) ─────────────────────────
  socket.on("leave-room", async (roomId, userId) => {
    socket.leave(roomId);
    await _removeParticipant(roomId, userId);
  });
});

async function _removeParticipant(roomId, userId) {
  if (!activeRooms.has(roomId)) return;
  const room = activeRooms.get(roomId);
  const p = room.participants.get(userId);
  if (!p) return;

  room.participants.delete(userId);
  io.to(roomId).emit("user-disconnected", userId);
  broadcastParticipants(roomId);

  // If room is now empty, end the meeting in DB
  if (room.participants.size === 0) {
    activeRooms.delete(roomId);
    try {
      const now = new Date();
      const meeting = await Meeting.findOne({ roomId, status: "active" });
      if (meeting) {
        const duration = Math.round((now - meeting.startedAt) / 60000);
        await Meeting.findOneAndUpdate(
          { roomId, status: "active" },
          { status: "ended", endedAt: now, duration }
        );
      }
    } catch (e) {}
  }
}

// port listening
server.listen(process.env.PORT || 3030, () => {
  console.log("server started at port:", process.env.PORT || 3030);
});
