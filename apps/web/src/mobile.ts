import { preview } from "./preview/options";
import { useRef, useSyncExternalStore, type Touch, type TouchEvent } from "react";
type NativeWindow = Window & { Capacitor?: { isNativePlatform?: () => boolean } };

export const isMobile = () =>
  typeof window !== "undefined" && (window as NativeWindow).Capacitor?.isNativePlatform?.() === true;

const narrow = typeof matchMedia === "function" ? matchMedia("(max-width: 760px)") : undefined;
function subscribe(change: () => void) {
  narrow?.addEventListener?.("change", change);
  return () => narrow?.removeEventListener?.("change", change);
}
export function shellActive() {
  return preview?.mobile ?? (isMobile() || !!narrow?.matches);
}
export function useShell() {
  return useSyncExternalStore(subscribe, shellActive, shellActive);
}

export function syncStatusBar(theme: string) {
  const dark = theme === "dark";
  for (const [method,options] of [
    ["setStyle",{style: dark ? "DARK" : "LIGHT"}],
    ["setBackgroundColor",{color: dark ? "#0b0b0d" : "#f5f5f7"}],
  ] as const) {
    void Promise.resolve().then(() => (window as any).Capacitor?.Plugins?.StatusBar?.[method](options)).catch(() => {});
  }
}

export function usePullDown(close: () => void) {
  const start = useRef<Touch | undefined>(undefined);
  return {
    onTouchStart(e: TouchEvent) {
      start.current = e.touches.length === 1 ? e.touches[0] : undefined;
    },
    onTouchEnd(e: TouchEvent) {
      const from = start.current, to = e.changedTouches[0];
      start.current = undefined;
      if (from && to && to.clientY-from.clientY > Math.max(75, Math.abs(to.clientX-from.clientX))) close();
    }
  };
}
