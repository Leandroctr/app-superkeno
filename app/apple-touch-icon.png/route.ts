import { appConfig } from "@/lib/app-config";
import { getAppSettings } from "@/lib/app-settings.server";
import { getAppleTouchIcon } from "@/lib/apple-touch-icon.server";

export const dynamic = "force-dynamic";

export async function GET() {
  const image = await getAppleTouchIcon(await getAppSettings(), appConfig.supabaseUrl);
  return new Response(Uint8Array.from(image), {
    headers: { "Content-Type": "image/png", "Cache-Control": "no-store" },
  });
}
