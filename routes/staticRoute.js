const express = require("express");
const { v4: uuidv4 } = require("uuid");
const Meeting = require("../model/meeting");

const router = express.Router();

// Static pages
router.get("/signup", (req, res) => {
  if (req.user) return res.redirect("/home");
  res.render("signup");
});

router.get("/login", (req, res) => {
  if (req.user) return res.redirect("/home");
  res.render("login");
});

router.get("/home", (req, res) => {
  if (!req.user) return res.redirect("/login");
  res.render("home", { user: req.user });
});

router.get("/logout", (req, res) => {
  res.clearCookie("token").redirect("/login");
});

// Root -> redirect to home (dashboard)
router.get("/", (req, res) => {
  if (req.user) return res.redirect("/home");
  res.redirect("/login");
});

// Create a new meeting room (requires auth)
router.get("/create-room", async (req, res) => {
  if (!req.user) return res.redirect("/login");
  const roomId = uuidv4();

  // Create meeting record in DB
  try {
    await Meeting.create({
      roomId,
      hostId: req.user._id,
      hostName: req.user.name,
      title: `${req.user.name}'s Meeting`,
    });
  } catch (e) {
    console.error("Meeting create error:", e.message);
  }

  res.redirect(`/room/${roomId}`);
});

// Join a room by ID (requires auth)
router.get("/room/:room", async (req, res) => {
  if (!req.user) {
    return res.redirect(`/login?redirect=/room/${req.params.room}`);
  }
  let isHost = false;
  try {
    const meeting = await Meeting.findOne({ roomId: req.params.room });
    if (meeting && meeting.hostId.toString() === req.user._id.toString()) {
      isHost = true;
    }
  } catch (e) {}
  res.render("room", {
    roomId: req.params.room,
    user: req.user,
    isHost,
  });
});

// Invite link (non-auth users get sent to signup with redirect)
router.get("/join/:room", (req, res) => {
  if (!req.user) {
    return res.redirect(`/signup?redirect=/room/${req.params.room}`);
  }
  res.redirect(`/room/${req.params.room}`);
});

module.exports = router;
