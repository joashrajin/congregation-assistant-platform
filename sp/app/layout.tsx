import type { LayoutProps } from "spacepress/app";
import "./site.css";

export const template = "blank";

export const metadata = {
  title: {
    default: "Congregation Assistant",
    template: "%s · Congregation Assistant",
  },
  description:
    "Mobile-first congregation platform with isolated workspaces, WordPress self-hosting, and /clm-mobile/v1 compatibility.",
  viewport: "width=device-width, initial-scale=1, viewport-fit=cover",
  themeColor: "#0e4c8a",
  links: [
    { rel: "manifest", href: "/manifest.webmanifest" },
    { rel: "icon", href: "/icons/app-icon.svg", type: "image/svg+xml" },
    { rel: "apple-touch-icon", href: "/icons/app-icon-180.png", sizes: "180x180" },
  ],
};

export default function Layout({ children }: LayoutProps) {
  return children;
}
