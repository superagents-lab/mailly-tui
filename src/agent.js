// What an AI agent may do in a running mly, through tui's agent server (`mly mcp`).
//
// An agent can look and move around: switch lists, move through them, open a conversation or a
// draft, scroll, search, narrow to an address, mark read or unread, copy a link. It can't send,
// discard, edit, reply, write, open a link, hand a conversation to another pane, sign in or quit. Those
// stay with the person at the keyboard. The mail it reads on screen is outside content.
import { agentServer } from "tui/agent";

export const AGENT_NAME = "mly";

// Keys an agent may press outside a dialog: moving, opening, scrolling, and the keys that only
// change what's shown (1–4 lists, / search, i address, z quotes, r refresh, t colors, u unread),
// m (mark read or unread) and o (a link's dialog, where an agent can copy it but not open it).
const MOVES = new Set(["up", "down", "left", "right", "pageup", "pagedown", "home", "end", "enter", "escape", "tab"]);
const LOOKS = new Set(["1", "2", "3", "4", "j", "k", "g", "G", "/", "i", "z", "r", "t", "u", " ", "m", "o"]);
// In a dialog an agent may use (search, choosing an address): typing and moving through it.
const FIELD = new Set(["up", "down", "left", "right", "home", "end", "enter", "escape", "backspace", "delete", "text"]);

/** Whether an agent may press this key now. `key` is mly's own form, as `keyOf` gives it. */
export function agentMayKey(state, key) {
  if (!state.signedIn || !key || key.ctrl || key.alt) return false;
  if (state.modal) {
    if (state.modal.agent) return FIELD.has(key.name);
    return key.name === "escape" || (key.name === "text" && (state.modal.agentKeys || []).includes(key.text));
  }
  if (key.name === "text") return LOOKS.has(key.text);
  // Enter on a draft asks to send it: an agent only highlights drafts, which shows them.
  if (key.name === "enter" && (state.view === "drafts" || state.view === "draft")) return false;
  return MOVES.has(key.name);
}

// Component actions an agent may run, by the component's id, outside a dialog and in one.
const ACTIONS = {
  lists: ["open", "focus"],
  inbox: ["select", "highlight", "focus"],
  drafts: ["highlight", "focus"],
  reader: ["scrollTo", "scrollToEnd", "focus"],
  draft: ["scrollTo", "scrollToEnd", "focus"],
};
const DIALOG_ACTIONS = {
  modal: ["close"],
  "modal-input": ["setValue", "submit", "focus"],
  "modal-choice": ["select", "highlight", "focus"],
};

/** The key `tui` makes of a shortcut like "j", "enter" or "ctrl+k", as it does for an agent's press. */
export function shortcutKey(shortcut) {
  const parts = String(shortcut).split("+");
  const name = parts.at(-1);
  const space = name === "space";
  const single = space || name.length === 1;
  return {
    name: single ? "char" : name,
    text: single ? (space ? " " : name) : "",
    event: "press",
    ctrl: parts.includes("ctrl"),
    alt: parts.includes("alt"),
    shift: parts.includes("shift"),
    alone: true,
  };
}

/**
 * The check tui runs before each step an agent asks for. `getState` returns mly's state now;
 * `keyOf` turns a tui key into mly's form; `onStep` hears every step, allowed or not.
 */
export function agentAllow({ getState, keyOf, onStep = () => {} }) {
  return (action) => {
    onStep(action);
    const state = getState();
    if (!state.signedIn) return false;
    const { ref, action: name, args } = action;
    if (name === "press") return args.length > 0 && args.every((s) => agentMayKey(state, keyOf(shortcutKey(s))));
    if (name === "type") return Boolean(state.modal?.agent);
    if (state.modal) {
      if (name === "close") return ref === "modal";
      if (name === "focus") return ref.startsWith("modal");
      return Boolean(state.modal.agent) && (DIALOG_ACTIONS[ref] || []).includes(name);
    }
    return (ACTIONS[ref] || []).includes(name);
  };
}

/** tui's agent server for mly: `mly mcp` serves it, and a running mly listens for it. */
export function mlyAgentServer(allow = () => false) {
  return agentServer({ name: AGENT_NAME, allow });
}
