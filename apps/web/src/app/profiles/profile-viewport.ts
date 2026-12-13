import type { Viewport } from "next";

// Keep Safari's landscape viewport stable between either grid and the feed.
export const profileViewport: Viewport = { viewportFit: "cover" };
