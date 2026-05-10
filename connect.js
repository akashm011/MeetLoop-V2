const mongoose = require("mongoose");

async function connectMongoDB(url) {
  return mongoose
    .connect(url, { useNewUrlParser: true, useUnifiedTopology: true })
    .then(() => console.log("Connected to MongoDB Atlas"))
    .catch((err) => console.error("Connection error:", err));
}
``;
module.exports = {
  connectMongoDB,
};
