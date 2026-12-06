import { createFileRoute } from "@tanstack/react-router";
import App from "@/orbit/App";

export const Route = createFileRoute("/")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Orbit Trader — Pocket Option e Avalon Broker" },
      {
        name: "description",
        content:
          "Automação Pocket Option em M1, M5 e M15 e leitura de setas na Avalon Broker com extensão executora.",
      },
      { property: "og:title", content: "Orbit Trader — Pocket Option e Avalon Broker" },
      {
        property: "og:description",
        content:
          "Automação Pocket Option em M1, M5 e M15 e leitura de setas na Avalon Broker com extensão executora.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: App,
});
