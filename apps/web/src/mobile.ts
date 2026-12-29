type NativeWindow = Window & { Capacitor?: { isNativePlatform?: () => boolean } };

export const isMobile = () =>
  typeof window !== "undefined" && (window as NativeWindow).Capacitor?.isNativePlatform?.() === true;
