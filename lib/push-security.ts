const HTTP_PROTOCOLS = new Set(["http:", "https:"]);

function parseHttpUrl(value: string, baseUrl?: string): URL | null {
  try {
    const parsed = baseUrl ? new URL(value, baseUrl) : new URL(value);
    return HTTP_PROTOCOLS.has(parsed.protocol) ? parsed : null;
  } catch {
    return null;
  }
}

export function isSafePushTargetUrl(value: unknown, baseUrl?: string): value is string {
  if (
    typeof value !== "string" ||
    !value ||
    value !== value.trim() ||
    /\s/.test(value)
  ) {
    return false;
  }

  if (value.startsWith("/")) {
    if (value.startsWith("//")) {
      return false;
    }

    const base = parseHttpUrl(baseUrl || "https://internal.invalid");
    if (!base) {
      return false;
    }

    const resolved = parseHttpUrl(value, base.href);
    return Boolean(resolved && resolved.origin === base.origin);
  }

  return /^https?:\/\//i.test(value) && Boolean(parseHttpUrl(value));
}

export function resolvePushTargetUrl(
  requestedValue: unknown,
  fallbackCandidates: unknown[],
  baseUrl?: string,
): string {
  if (isSafePushTargetUrl(requestedValue, baseUrl)) {
    return requestedValue;
  }

  for (const candidate of fallbackCandidates) {
    if (isSafePushTargetUrl(candidate, baseUrl)) {
      return candidate;
    }
  }

  return "/";
}
