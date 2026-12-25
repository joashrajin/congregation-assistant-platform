export type AppMode = "platform" | "congregation";

export function getAppMode(): AppMode {
  const raw = process.env.CLM_APP_MODE;
  if (typeof raw === "string" && raw.trim().toLowerCase() === "congregation") {
    return "congregation";
  }
  return "platform";
}

export function isPlatformMode(): boolean {
  return getAppMode() === "platform";
}
