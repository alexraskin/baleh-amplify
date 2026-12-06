export function messageElementId(key: string) {
  return `message-${key}`;
}

/** Scrolls to a quoted message and flashes it. Older than the loaded history: nothing to do. */
// ponytail: no fetch-until-found for unloaded quotes; add if people reply to old messages a lot
export function jumpTo(key: string) {
  const element = document.getElementById(messageElementId(key));
  if (!element) return;
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  element.scrollIntoView({ block: "center", behavior: reduceMotion ? "auto" : "smooth" });
  element.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 900, easing: "ease-out" });
}
