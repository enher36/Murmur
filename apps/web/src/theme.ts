let cleanup: ReturnType<typeof setTimeout> | undefined;

export function switchTheme(button: HTMLButtonElement, applyTheme: () => void) {
  const root = document.documentElement;
  if (cleanup !== undefined) {
    clearTimeout(cleanup);
    root.classList.remove("theme-switching");
    cleanup = undefined;
  }
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    applyTheme();
    return;
  }
  if (!document.startViewTransition) {
    root.classList.add("theme-switching");
    cleanup = setTimeout(() => {
      root.classList.remove("theme-switching");
      cleanup = undefined;
    }, 420);
    applyTheme();
    return;
  }

  const { left, top, width, height } = button.getBoundingClientRect();
  const x = left + width / 2;
  const y = top + height / 2;
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const center = `at ${x}px ${y}px`;
  const transition = document.startViewTransition(applyTheme);
  transition.ready.then(() => {
    root.animate({
      clipPath: [`circle(0px ${center})`, `circle(${radius}px ${center})`],
    }, {
      duration: 460,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      pseudoElement: "::view-transition-new(root)",
    });
  }, () => {
    // A newer transition can skip this snapshot. The theme update still runs.
  });
}
