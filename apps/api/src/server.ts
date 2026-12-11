import { createApp } from "./app.js";
import { mkdir } from "node:fs/promises";
import { jwtSecret } from "./lib/auth.js";

const port = Number(process.env.PORT || 4000);
if (process.env.NODE_ENV === "production") jwtSecret();
await mkdir(process.env.STORAGE_DIR || "./storage", { recursive: true });
createApp().listen(port, "0.0.0.0", () => {
  console.log(`iDroid Cloud API listening on http://0.0.0.0:${port}`);
});
