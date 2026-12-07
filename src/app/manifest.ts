import type { MetadataRoute } from "next";

/** Makes the app installable on a phone ("Install app" / "Add to Home Screen"), which is also what lets iPhones receive push. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "RetailsPro",
    short_name: "RetailsPro",
    description: "Inventory, sales and courier settlement.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#0b0f14",
    theme_color: "#f97316",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
