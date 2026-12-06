import { createFileRoute } from "@tanstack/react-router";
import { app } from "@/lib/orbit-api.server";

export const Route = createFileRoute("/api/extension.zip")({
  server: {
    handlers: {
      GET: async ({ request }) => app.handle("GET", "/api/extension.zip", request),
    },
  },
});
