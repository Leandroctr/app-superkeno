import "server-only";

export function collectiveEnabled(): boolean {
  return process.env.VERCEL_ENV === "production" && process.env.PUSH_COLLECTIVE_ENABLED === "true";
}
