import { createFileRoute } from "@tanstack/react-router";
import { app } from "@/lib/orbit-api.server";

export const Route = createFileRoute("/api/verify-candle-result")({
  server: {
    handlers: {
      POST: async ({ request }) => app.handle("POST", "/api/verify-candle-result", request),
    },
  },
});
