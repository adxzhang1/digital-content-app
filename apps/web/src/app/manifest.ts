import type { MetadataRoute } from "next";

export const dynamic = "force-static";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Orbit",
    short_name: "Orbit",
    description: "Follow your favorite creators and discover exclusive work.",
    start_url: "/",
    display: "standalone",
    background_color: "#f7f5ef",
    theme_color: "#f7f5ef",
    icons: [192, 512].map(size => ({
      src: `/orbit-${size}.png`, sizes: `${size}x${size}`, type: "image/png",
    })),
  };
}
