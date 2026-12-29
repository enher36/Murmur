import type { PointerEvent } from "react";

export function trackSpotlight(event: Pick<PointerEvent<HTMLElement>, "currentTarget" | "pointerType" | "clientX" | "clientY">) {
  if (event.pointerType !== "mouse" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const card = event.currentTarget;
  const { left, top } = card.getBoundingClientRect();
  card.style.setProperty("--spot-x", (event.clientX - left) + "px");
  card.style.setProperty("--spot-y", (event.clientY - top) + "px");
}
