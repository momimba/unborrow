import type { ReactNode } from "react";
import localFont from "next/font/local";
import "./system.css";
import Shell from "./navigation";
import Footer from "./footer";
import { ThemeBootstrap } from "./theme-bootstrap";
import { ReviewSurface } from "./local-review";

const OverusedGrotesk = localFont({
  src: [
    { path: "../fonts/Overused-Grotesk-main/OverusedGrotesk-Light.woff2", weight: "300" },
    { path: "../fonts/Overused-Grotesk-main/OverusedGrotesk-Regular.woff2", weight: "400" },
    { path: "../fonts/Overused-Grotesk-main/OverusedGrotesk-Medium.woff2", weight: "500" },
  ],
  display: "block", variable: "--font-text", adjustFontFallback: false, preload: false,
  // Match the existing text metrics so the mobile header retains its spacing.
  declarations: [{ prop: "size-adjust", value: "94%" }],
});
const SuperiorMono = localFont({
  src: "../fonts/LTSuperiorMono/LTSuperiorMono-Regular.woff2",
  weight: "400",
  display: "block", variable: "--font-mono", adjustFontFallback: false, preload: false,
  // Declare the font's native metrics to keep wrapped addresses aligned at 12.5px.
  declarations: [
    { prop: "ascent-override", value: "80%" },
    { prop: "descent-override", value: "20%" },
  ],
});

export const metadata = {
  title: { default: "Unborrow — Stellar Testnet", template: "%s — Unborrow" },
  description: "Settle an existing USDC loan against XLM collateral on Stellar Testnet.",
  robots: { index: false, follow: false },
};

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="light" suppressHydrationWarning
      className={[OverusedGrotesk.variable, SuperiorMono.variable].join(" ")}>
      <head><ThemeBootstrap /></head>
      <body>
        <a className="skip" href="#main">Skip to content</a>
        <Shell>{children}</Shell>
        {process.env.NODE_ENV === "development" && <ReviewSurface />}
        <Footer />
      </body>
    </html>
  );
}
