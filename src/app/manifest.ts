import type { MetadataRoute } from "next";
export const dynamic = "force-static";
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "QueueLess — Local queues and services",
    short_name: "QueueLess",
    id: "/",
    description: "Find local businesses, join queues and track service orders.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#fffefa",
    theme_color: "#f7d563",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
