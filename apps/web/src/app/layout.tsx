import type { Metadata, Viewport } from "next";
import { AuthProvider } from "@/features/auth/auth-provider";
import "@fontsource-variable/inter";
import "@fontsource-variable/fraunces";
import "./globals.css";
import { QueryProvider } from "./query-provider";
import { Navigation } from "./navigation";

export const metadata: Metadata = {
  title: { default: "Orbit · Discover independent creators", template: "%s · Orbit" },
  description: "Discover creators, follow their work, and unlock exclusive photos and videos on Orbit.",
  applicationName: "Orbit",
  appleWebApp: { capable: true, title: "Orbit", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#f7f5ef",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <QueryProvider>
          <AuthProvider>
            <Navigation />
            {children}
          </AuthProvider>
        </QueryProvider>
      </body>
    </html>
  );
}
