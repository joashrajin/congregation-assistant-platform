import type { RouteResponse } from "spacepress/server";

export const access = "anyone";

export async function GET(): Promise<RouteResponse> {
  const manifest = {
    name: "Congregation Assistant",
    short_name: "CongAssist",
    description: "Mobile-first companion web app for paired phones and iPads.",
    start_url: "/app",
    scope: "/app",
    display: "standalone",
    background_color: "#f8fafc",
    theme_color: "#1e3a5f",
  };
  return {
    status: 200,
    headers: {
      "content-type": "application/manifest+json; charset=utf-8",
      "cache-control": "public, max-age=3600",
      "x-content-type-options": "nosniff",
    },
    body: JSON.stringify(manifest) ?? "{}",
  };
}
