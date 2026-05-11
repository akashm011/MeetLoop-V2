const express = require("express");
const User = require("../model/user");
const router = express.Router();

// Handle User Signup
router.post("/", async (req, res) => {
  const { name, email, password } = req.body;
  const redirect = req.query.redirect || "/home";

  if (!name || !email || !password) {
    return res.render("signup", { error: "All fields are required.", redirect });
  }
  if (password.length < 6) {
    return res.render("signup", { error: "Password must be at least 6 characters.", redirect });
  }

  try {
    const existing = await User.findOne({ email });
    if (existing) {
      return res.render("signup", { error: "Email already registered. Please log in.", redirect });
    }
    await User.create({ name, email, password });

    // Auto-login after signup
    const token = await User.matchPasswordAndGenerateToken(email, password);
    return res.cookie("token", token, { httpOnly: true }).redirect(redirect);
  } catch (error) {
    console.error("Signup error:", error.message);
    return res.render("signup", { error: "Something went wrong. Please try again.", redirect });
  }
});

// Handle User Login
router.post("/login", async (req, res) => {
  const { email, password } = req.body;
  const redirect = req.query.redirect || "/home";

  if (!email || !password) {
    return res.render("login", { error: "Email and password are required.", redirect });
  }

  try {
    const token = await User.matchPasswordAndGenerateToken(email, password);
    return res.cookie("token", token, { httpOnly: true }).redirect(redirect);
  } catch (error) {
    return res.render("login", { error: "Incorrect email or password.", redirect });
  }
});

module.exports = router;
