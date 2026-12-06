import { createFileRoute } from "@tanstack/react-router";
import { app } from "@/lib/orbit-api.server";

export const Route = createFileRoute("/api/analyze-chart")({
  server: {
    handlers: {
      POST: async ({ request }) => app.handle("POST", "/api/analyze-chart", request),
    },
  },
});
