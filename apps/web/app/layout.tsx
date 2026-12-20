import { AuthProvider } from "../context/auth";
import { GenerationProvider } from "../context/generation";
import { LanguageProvider } from "../context/language";
import { ContentModeProvider } from "../context/contentMode";
import { PostHogProvider } from "../context/posthog";
import LayoutShell from "./components/LayoutShell";
import ServiceWorkerInit from "./components/ServiceWorkerInit";
import MediaErrorHandler from "./components/MediaErrorHandler";
import NotificationPermissionInit from "./components/NotificationPermissionInit";
import AgeGate from "./components/AgeGate";
import CookieConsent from "./components/CookieConsent";
import "./globals.css";

export const metadata = {
  title: "virtflirt.ai",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/favicon.svg", type: "image/svg+xml" },
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon-48x48.png", sizes: "48x48", type: "image/png" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  manifest: "/site.webmanifest",
};

export const viewport = {
  themeColor: "#0b0b0d",
};

export default function RootLayout({ children }: { children: import("react").ReactNode }) {
  return (
    <html lang="en">
      <body>
        <ServiceWorkerInit />
        <MediaErrorHandler />
        <AuthProvider>
          <PostHogProvider>
            <NotificationPermissionInit />
            <LanguageProvider>
              <ContentModeProvider>
                <GenerationProvider>
                  <LayoutShell>{children}</LayoutShell>
                  <AgeGate />
                  <CookieConsent />
                </GenerationProvider>
              </ContentModeProvider>
            </LanguageProvider>
          </PostHogProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
