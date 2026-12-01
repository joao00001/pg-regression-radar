// One vertical cursor shared by every panel with a time axis: move the pointer over one
// and the others show the same moment. It is not part of the board's state: moving a
// cursor must not redraw panels, so each panel moves its own line when told.

const listeners = new Set();
let at = null;

export const crosshair = {
  get: () => at,
  // ms, or null when the pointer left. Telling the same value twice does nothing.
  set(ms) {
    const v = Number.isFinite(ms) ? ms : null;
    if (v === at) return;
    at = v;
    for (const fn of [...listeners]) fn(at);
  },
  // Returns what undoes it.
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
};
