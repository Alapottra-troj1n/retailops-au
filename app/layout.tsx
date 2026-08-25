import type { Metadata } from "next";
import localFont from "next/font/local";
import { Toaster } from "sonner";
import { QueryProvider } from "@/components/providers/query-provider";
import { PushNotificationManager } from "@/components/push-notification-manager";
import "./globals.css";

/**
 * Inter, self-hosted.
 *
 * WHY NOT next/font/google
 *   `Inter` from next/font/google downloads the woff2 from fonts.gstatic.com at
 *   BUILD time, on every build, with no offline fallback. Any network that
 *   cannot reach Google — a firewall, a proxy, CI without egress, a flaky
 *   connection — fails the build with `connect ETIMEDOUT 142.250.x.x:443`
 *   after three retries. A typeface is not a good reason for the build to need
 *   the internet.
 *
 * WHERE THE FILE CAME FROM
 *   @fontsource-variable/inter (npm), which packages the same Google Fonts
 *   files. `inter-latin-wght-normal.woff2` is the variable-weight latin subset —
 *   the exact file next/font/google was fetching, so the rendered result is
 *   unchanged. 48KB. To update it, reinstall that package and re-copy the file.
 *
 * The `--font-inter` variable name is kept so globals.css and every
 * `font-sans` consumer carry on working untouched.
 */
const inter = localFont({
  src: "./fonts/inter-latin-wght-normal.woff2",
  variable: "--font-inter",
  display: "swap",
  weight: "100 900",
  style: "normal",
  // Metric-adjusted fallback: reserves the right space before the webfont
  // arrives, so swapping it in does not shift the layout (CLS).
  fallback: ["system-ui", "-apple-system", "Segoe UI", "Roboto", "Helvetica Neue", "Arial", "sans-serif"],
  adjustFontFallback: "Arial",
});

export const metadata: Metadata = {
  title: "AU Payroll | Workforce Management",
  description: "Modern Australian payroll & workforce management platform. Manage rosters, timesheets, leave, and payroll — all in one place.",
  keywords: ["payroll", "workforce management", "rostering", "timesheets", "employee management", "australia"],
  icons: {
    icon: "/favicon.ico",
    apple: "/icons/icon-192x192.png",
  },
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "AU Payroll",
  },
};

export const viewport = {
  themeColor: "#3724B3",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${inter.variable} font-sans antialiased`} suppressHydrationWarning>
        <QueryProvider>
          {children}
          <PushNotificationManager />
        </QueryProvider>
        <script
          dangerouslySetInnerHTML={{
            __html: `
              if ('serviceWorker' in navigator) {
                window.addEventListener('load', function() {
                  navigator.serviceWorker.register('/sw.js').then(function(registration) {
                    console.log('ServiceWorker registration successful');
                  }, function(err) {
                    console.log('ServiceWorker registration failed: ', err);
                  });
                });
              }
            `,
          }}
        />
        <Toaster
          position="top-right"
          richColors
          closeButton
          toastOptions={{
            duration: 4000,
            style: {
              fontFamily: 'var(--font-inter)',
            },
          }}
        />
      </body>
    </html>
  );
}
