const express = require("express");
const Meeting = require("../model/meeting");
const router = express.Router();

// Get meeting history for logged-in user
router.get("/history", async (req, res) => {
  if (!req.user) return res.status(401).json({ error: "Unauthorized" });
  try {
    const meetings = await Meeting.find({
      $or: [
        { hostId: req.user._id },
        { "participants.name": req.user.name }
      ]
    })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();
    res.json(meetings);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
