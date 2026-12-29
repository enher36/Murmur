import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { trackSpotlight } from "../src/spotlight";
import { switchTheme } from "../src/theme";

describe("Theme switching", () => {
  const button = {
    getBoundingClientRect: () => ({ left: 80, top: 40, width: 40, height: 20 }),
  } as HTMLButtonElement;

  function setup(reduced = false) {
    const root = { animate: vi.fn(), classList: { add: vi.fn(), remove: vi.fn() } };
    vi.stubGlobal("document", { documentElement: root });
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: reduced && query === "(prefers-reduced-motion: reduce)",
    }));
    return root;
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("reveals the new snapshot from the selected button to the farthest corner", async () => {
    const root = setup();
    vi.stubGlobal("innerWidth", 400);
    vi.stubGlobal("innerHeight", 450);
    const apply = vi.fn();
    const start = vi.fn((update: () => void) => {
      update();
      return { ready: Promise.resolve() };
    });
    Object.assign(document, { startViewTransition: start });
    switchTheme(button, apply);
    expect(start).toHaveBeenCalledOnce();
    expect(apply).toHaveBeenCalledOnce();
    expect(root.animate).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(root.animate).toHaveBeenCalledWith({
      clipPath: ["circle(0px at 100px 50px)", "circle(500px at 100px 50px)"],
    }, {
      duration: 460, easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      pseudoElement: "::view-transition-new(root)",
    });
  });

  it("keeps fallback colors transitioning until 420ms after the last switch", () => {
    vi.useFakeTimers();
    const { classList } = setup();
    const apply = vi.fn();
    switchTheme(button, apply);
    expect(classList.add).toHaveBeenCalledWith("theme-switching");
    expect(apply).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(200);
    switchTheme(button, apply);
    classList.remove.mockClear();
    vi.advanceTimersByTime(419);
    expect(classList.remove).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(classList.remove).toHaveBeenCalledWith("theme-switching");
  });

  it("applies reduced motion immediately without either animation", () => {
    const root = setup(true);
    const start = vi.fn(), apply = vi.fn();
    Object.assign(document, { startViewTransition: start });
    switchTheme(button, apply);
    expect(apply).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
    expect(root.classList.add).not.toHaveBeenCalled();
    expect(root.animate).not.toHaveBeenCalled();
  });
});

describe("Expressive motion", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("locates the light relative to the card and ignores touch and reduced motion", () => {
    const setProperty = vi.fn();
    const getBoundingClientRect = vi.fn(() => ({ left: 18, top: 40 }));
    const currentTarget = { style: { setProperty }, getBoundingClientRect } as unknown as HTMLElement;
    const event = { currentTarget, clientX: 48, clientY: 56, pointerType: "mouse" } as const;
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    trackSpotlight(event);
    expect(setProperty.mock.calls).toEqual([["--spot-x", "30px"], ["--spot-y", "16px"]]);
    trackSpotlight({ ...event, pointerType: "touch" });
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
    trackSpotlight(event);
    expect(getBoundingClientRect).toHaveBeenCalledTimes(1);
    expect(setProperty).toHaveBeenCalledTimes(2);
  });

  it("limits stagger to twelve siblings and disables movement without hiding content", () => {
    const css = readFileSync(new URL("../src/motion.css", import.meta.url), "utf8");
    expect(css).toMatch(/:nth-child\(-n\+12 of [^{]+\{[^}]+35ms/);
    expect([...css.matchAll(/--reveal-index:(\d+)/g)].map(m => Number(m[1])))
      .toEqual(Array.from({ length: 11 }, (_, i) => i + 1));
    const reduced = css.split("@media (prefers-reduced-motion: reduce)")[1];
    expect(reduced).toContain("animation:none!important");
    expect(reduced).toContain("transition:none!important");
    expect(reduced).toContain("opacity:1!important");
  });
});
