// Two small parts built on tui's primitive contract, for what its components don't do:
// - Hotspot: a spot on screen that a click acts on (a link in the mail, the address picker).
// - KeyScope: a part that takes keys while it has the focus (the keys of a confirmation dialog).
import { definePrimitive } from "tui";

const none = () => ({});

/**
 * Spots a click acts on. Draw `Hotspot.Spot(root, rect, null, { value, label })` for each; a left
 * click on one calls `onPress(value)`. Nothing is drawn: the text under it is drawn as usual.
 */
export const Hotspot = definePrimitive({
  name: "hotspot",
  state: none,
  api: none,
  slots: (slot, Root) => ({
    Root,
    Spot: slot("spot", {
      mouse: (key, spot) => {
        const mouse = key.mouse;
        if (mouse?.action !== "press" || mouse.button !== "left") return false;
        spot.props.onPress?.(spot.value);
        return true;
      },
    }),
  }),
});

/**
 * Takes keys while it has the focus: inside a dialog, the only part that does. `onKey(key)` returns
 * true when it handled one; Escape it leaves alone goes on to the dialog, which closes.
 */
export const KeyScope = definePrimitive({
  name: "keys",
  state: none,
  api: none,
  slots: (slot, Root) => ({
    Root,
    Area: slot("area", {
      focusable: true,
      keys: (key, area) => Boolean(area.props.onKey?.(key)),
    }),
  }),
});
