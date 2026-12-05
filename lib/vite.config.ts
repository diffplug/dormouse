import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { workspaceSourceAliases } from "../scripts/workspace-sources.mjs";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: workspaceSourceAliases(),
  },
  // Every interface, like the website's dev server, so a phone on the tailnet
  // can open it. It serves the UI on the fake adapter and holds no token.
  server: { host: true },
});
