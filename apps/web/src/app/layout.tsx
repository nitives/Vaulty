import type { Metadata } from "next";
import localFont from "next/font/local";
import { VaultyMotionConfig } from "@/components/layout/VaultyMotionConfig";
import { SettingsProvider } from "@/lib/settings";
import { AuthProvider } from "@/lib/auth";
import { LiveSyncProvider } from "@/lib/liveSync";
import "./globals.css";

const SFPro = localFont({
  src: "../../public/fonts/SF-Pro.ttf",
  variable: "--font-sf-pro",
  preload: false,
  display: "swap",
});

const Inter = localFont({
  src: "../../public/fonts/InterVariable.woff2",
  variable: "--font-inter",
  weight: "100 900",
  preload: false,
  display: "swap",
});

export const metadata: Metadata = {
  title: "Vaulty",
  description: "Your local-first scrapbook for screenshots, notes, and links.",
};

// Blocking script to prevent theme flash on load
// Runs before React hydrates to apply saved theme immediately
// Also sets a global for React to read synchronously
// NOTE: This runs in <head> so it can only modify <html>, not <body>
const themeScript = `
(function() {
  var platform = window.electronAPI?.getPlatform?.() ||
    navigator.userAgentData?.platform || navigator.platform;
  document.documentElement.setAttribute(
    'data-platform', /^(darwin|mac)/i.test(platform) ? 'macos' : 'other'
  );
  try {
    var stored = localStorage.getItem('vaulty-settings');
    if (stored) {
      var settings = JSON.parse(stored);
      window.__VAULTY_SETTINGS__ = settings;
      var theme = settings.theme || 'system';
      var isDark = theme === 'dark' || 
        (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
      if (isDark) {
        document.documentElement.classList.add('dark');
      }
      if (settings.transparency && settings.titlebarTransparent) {
        document.documentElement.classList.add('titlebar-transparent');
      }
      if (settings.inputBarPosition === 'top') {
        document.documentElement.classList.add('input-bar-top');
      }
      if (settings.startCollapsed) {
        document.documentElement.classList.add('sidebar-start-collapsed');
      }
      if (settings.usePointerCursors !== false) {
        document.documentElement.classList.add('pointer-cursors');
      }
      // Apply accent color
      var accentColor = settings.accentColor || 'blue';
      document.documentElement.setAttribute('data-accent', accentColor);
    } else {
      window.__VAULTY_SETTINGS__ = null;
      if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
        document.documentElement.classList.add('dark');
      }
      document.documentElement.classList.add('pointer-cursors');
      document.documentElement.setAttribute('data-accent', 'blue');
    }
  } catch (e) {
    window.__VAULTY_SETTINGS__ = null;
    document.documentElement.classList.add('pointer-cursors');
    document.documentElement.setAttribute('data-accent', 'blue');
  }
})();
`;

// Script that runs at start of body to apply transparent-mode class
// Must be separate because body doesn't exist when head scripts run
const settingsScript = `
(function() {
  try {
    var settings = window.__VAULTY_SETTINGS__;
    if (settings && settings.transparency) {
      document.body.classList.add('transparent-mode');
    }
    if (settings && settings.transparency && settings.sidebarTransparent) {
      document.body.classList.add('sidebar-transparent');
    }
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <link rel="icon" href="/icon.ico" />
        <link
          rel="apple-touch-icon"
          sizes="180x180"
          href="/apple-touch-icon.png"
        />
      </head>
      <body
        suppressHydrationWarning
        className={`${SFPro.variable} ${Inter.variable} antialiased`}
      >
        <AuthProvider>
          <LiveSyncProvider>
            <SettingsProvider>
              <VaultyMotionConfig>
                <script dangerouslySetInnerHTML={{ __html: settingsScript }} />
                {children}
              </VaultyMotionConfig>
            </SettingsProvider>
          </LiveSyncProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
