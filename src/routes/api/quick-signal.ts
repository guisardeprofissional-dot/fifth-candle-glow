import { createFileRoute } from "@tanstack/react-router";
import { app } from "@/lib/orbit-api.server";

export const Route = createFileRoute("/api/quick-signal")({
  server: {
    handlers: {
      POST: async ({ request }) => app.handle("POST", "/api/quick-signal", request),
    },
  },
});
