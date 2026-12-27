import type { MetadataRoute } from "next";

export const dynamic = "force-static";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Orbit",
    short_name: "Orbit",
    description: "Follow your favorite creators and discover exclusive work.",
    start_url: "/",
    display: "standalone",
    background_color: "#0b0b0e",
    theme_color: "#0b0b0e",
    icons: [192, 512].map(size => ({
      src: `/orbit-${size}.png`, sizes: `${size}x${size}`, type: "image/png",
    })),
  };
}
