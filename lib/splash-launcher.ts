export const splashTiming = {
  settings: 5000,
  sdk: 1200,
  permission: 45000,
  synchronization: 8000,
  failureNotice: 3000,
  minOffer: 4000,
  maxOffer: 20000,
} as const;

export type VipAvailability = "pending" | "eligible" | "bypass";
export type VipState = "idle" | "permission" | "sync" | "done" | "failed";
export type VipResult = "confirmed" | "cancelled" | "failed";
export type LaunchPhase =
  | "loading" | "offline" | "settings-error" | "destination-error"
  | "sdk" | "offer" | "permission" | "sync" | "vip-error" | "open";

export function getCommercialDestination(value: string, origin: string) {
  try {
    const url = new URL(value.trim());
    if (url.protocol === "https:" && !url.username && !url.password && url.origin !== origin) {
      return url.href;
    }
  } catch {
    return undefined;
  }
}

export function getVipWindow(duration: number) {
  const ms = Number.isFinite(duration) ? duration : splashTiming.minOffer;
  return Math.min(splashTiming.maxOffer, Math.max(splashTiming.minOffer, ms));
}

export function getLaunchPhase(input: {
  online: boolean;
  settings: "loading" | "ready" | "failed";
  hasDestination: boolean;
  notificationsEnabled: boolean;
  vip: VipState;
  availability: VipAvailability;
  sdkExpired: boolean;
}): LaunchPhase {
  if (!input.online) return "offline";
  if (input.settings === "loading") return "loading";
  if (input.settings === "failed") return "settings-error";
  if (!input.hasDestination) return "destination-error";
  if (input.vip === "permission" || input.vip === "sync") return input.vip;
  if (input.vip === "failed") return "vip-error";
  if (!input.notificationsEnabled || input.vip === "done" || input.sdkExpired) return "open";
  if (input.availability === "eligible") return "offer";
  return input.availability === "pending" ? "sdk" : "open";
}

type VipAdapter = {
  requestPermission: () => Promise<boolean>;
  activeSubscription: () => string | null;
  subscribe: (listener: () => void) => () => void;
  synchronize: (id: string) => Promise<boolean>;
};

function withDeadline<T>(
  task: (signal: AbortSignal) => Promise<T>,
  parent: AbortSignal,
  ms: number,
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (parent.aborted) {
      reject(parent.reason);
      return;
    }
    const controller = new AbortController();
    function abort() { controller.abort(); }
    function cleanup() {
      clearTimeout(timer);
      parent.removeEventListener("abort", abort);
    }
    const timer = setTimeout(abort, ms);
    parent.addEventListener("abort", abort, { once: true });
    controller.signal.addEventListener("abort", () => {
      cleanup();
      reject(controller.signal.reason);
    }, { once: true });

    // Start synchronously to preserve the user gesture for the native prompt.
    try {
      task(controller.signal).then(resolve, reject).finally(cleanup);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

function waitForSubscription(adapter: VipAdapter, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    function cleanup() {
      unsubscribe();
      signal.removeEventListener("abort", abort);
    }
    function abort() {
      cleanup();
      reject(signal.reason);
    }
    function check() {
      const id = adapter.activeSubscription();
      if (id) {
        cleanup();
        resolve(id);
      }
    }
    const unsubscribe = adapter.subscribe(check);
    signal.addEventListener("abort", abort, { once: true });
    check();
  });
}

export async function completeVipActivation(
  adapter: VipAdapter,
  signal: AbortSignal,
  onSynchronization: () => void,
  deadlines: { permission: number; synchronization: number } = splashTiming,
): Promise<VipResult> {
  try {
    const granted = await withDeadline(() => adapter.requestPermission(), signal, deadlines.permission);
    if (signal.aborted) return "cancelled";
    if (!granted) return "cancelled";

    onSynchronization();
    const confirmed = await withDeadline(async (phaseSignal) => {
      const id = await waitForSubscription(adapter, phaseSignal);
      if (phaseSignal.aborted) return false;
      return await adapter.synchronize(id) && adapter.activeSubscription() === id;
    }, signal, deadlines.synchronization);
    return !signal.aborted && confirmed ? "confirmed" : "failed";
  } catch {
    return signal.aborted ? "cancelled" : "failed";
  }
}
