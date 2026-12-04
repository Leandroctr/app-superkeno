import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { identityColor } from "@/lib/pwa-identity";

const maxIconBytes = 2 * 1024 * 1024;
const fallbackFile = path.join(process.cwd(), "public", "icons", "superkeno-icon-192.png");

export function storageIconUrl(value: string, backend: string): URL | undefined {
  try {
    const url = new URL(value);
    const configured = new URL(backend);
    // Only public raster objects on the configured Storage origin may be fetched by the server.
    if (url.protocol === "https:" && url.origin === configured.origin && !url.username && !url.password &&
        /^\/storage\/v1\/object\/public\/app-assets\/icon(?:192|512)\/[\w.-]+\.(?:png|jpe?g|webp)$/i.test(url.pathname)) {
      return url;
    }
  } catch {
    return undefined;
  }
}

async function downloadIcon(url: URL, signal: AbortSignal) {
  const response = await fetch(url, { redirect: "error", cache: "no-store", signal });
  const type = response.headers.get("content-type")?.split(";", 1)[0];
  if (!response.ok || !response.body || !/^image\/(?:png|jpeg|webp)$/.test(type ?? "") ||
      Number(response.headers.get("content-length")) > maxIconBytes) {
    await response.body?.cancel();
    return;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.length;
      if (size > maxIconBytes) {
        await reader.cancel();
        return;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

async function renderIcon(bytes: Buffer, background: string) {
  const image = sharp(bytes, { limitInputPixels: 1024 * 1024 });
  const { format, width, height } = await image.metadata();
  if (!format || !["png", "jpeg", "webp"].includes(format) || !width || width !== height) return;
  return image.resize(180, 180).flatten({ background }).png().toBuffer();
}

export async function getAppleTouchIcon(
  settings: { icon192Url: string; icon512Url: string; backgroundColor: string },
  backend: string,
) {
  const background = identityColor(settings.backgroundColor, "#101828");
  const signal = AbortSignal.timeout(2000);
  for (const source of [settings.icon192Url, settings.icon512Url]) {
    const url = storageIconUrl(source, backend);
    if (!url || signal.aborted) continue;
    try {
      const bytes = await downloadIcon(url, signal);
      const rendered = bytes && await renderIcon(bytes, background);
      if (rendered) return rendered;
    } catch {
      // A missing or invalid upload leaves the provisioned tenant icon available.
    }
  }
  const fallback = await renderIcon(await readFile(fallbackFile), background);
  if (!fallback) throw new Error("Ícone de instalação de contingência inválido");
  return fallback;
}
