// Colors, as tui styles. `palette(dark)` gives the tui theme the components draw with, and the few
// styles of mly's own: the bars, the cards that head each message, and the selected row's washes.
import { defaultTheme } from "tui";

export function palette(dark = true) {
  const accent = dark ? "#6ab0ff" : "#1066c6";
  const up = dark ? "#5ce08b" : "#15803d";
  const warn = dark ? "#f0b04a" : "#b45309";
  const down = dark ? "#f26d7d" : "#dc2626";
  const border = dark ? "#4a5568" : "#94a3b8";
  const muted = dark ? "#8b98a9" : "#64748b";
  const wash = dark ? "#1b2a3d" : "#e3eefb";
  // The selected row of a list that doesn't have the keys: still marked, more quietly.
  const idleWash = dark ? "#262a32" : "#eceff4";
  const bar = dark ? "#21262e" : "#e8ecf1";
  const card = dark ? "#181d25" : "#f3f5f8";
  return {
    dark,
    theme: {
      ...defaultTheme,
      primary: { fg: accent, bold: true },
      success: { fg: up },
      destructive: { fg: down, bold: true },
      muted: { fg: muted },
      highlight: { bg: wash },
      selected: { bg: idleWash },
      code: { fg: muted },
      link: { fg: accent },
      heading: { fg: accent, bold: true },
      border: { fg: border },
      match: { fg: warn, bold: true },
    },
    accent: { fg: accent },
    accentBold: { fg: accent, bold: true },
    up: { fg: up },
    warn: { fg: warn },
    warnBold: { fg: warn, bold: true },
    down: { fg: down },
    downBold: { fg: down, bold: true },
    muted: { fg: muted },
    border: { fg: border },
    wash: { bg: wash },
    idleWash: { bg: idleWash },
    bar: { bg: bar },
    card: { bg: card },
  };
}
