import { createFileRoute } from "@tanstack/react-router";
import { app } from "@/lib/orbit-api.server";

export const Route = createFileRoute("/api/server-time")({
  server: {
    handlers: {
      GET: async ({ request }) => app.handle("GET", "/api/server-time", request),
    },
  },
});
