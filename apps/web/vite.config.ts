import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const apiProxy = {
  target: "http://127.0.0.1:4000",
  configure(proxy) {
    proxy.on("proxyReq", proxyReq => proxyReq.removeHeader("origin"));
  }
};

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { "/api": apiProxy, "/health": apiProxy } }
});
