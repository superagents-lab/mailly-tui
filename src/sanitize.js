// Everything that comes from an email (body, subject, sender name, addresses, attachment names) is
// written by strangers. Before it reaches the terminal it passes through here, so it can only ever
// be printable text: no escape sequences that set the window title, write the clipboard (OSC 52),
// forge hyperlinks (OSC 8), move the cursor or redraw the screen.

// ESC-introduced sequences. String-type ones (OSC, DCS, SOS, PM, APC) run until BEL or ST, or to the
// end of the input when a sender leaves them open; CSI runs to its final byte.
const ESC_SEQUENCE = /\x1b(?:[\]PX^_][\s\S]*?(?:\x07|\x1b\\|$)|\[[0-?]*[ -/]*[@-~]?|[ -/]*[0-~]?)/g;
// 8-bit C1 forms of the same introducers (CSI 0x9b, OSC 0x9d, DCS 0x90, ...).
const C1_STRING = /[\x90\x98\x9d\x9e\x9f][\s\S]*?(?:\x07|\x9c|\x1b\\|$)/g;
const C1_CSI = /\x9b[0-?]*[ -/]*[@-~]?/g;
// Remaining controls: C0 except tab and newline, DEL, C1.
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
// Bidirectional overrides and isolates can make text read differently from what it is
// (a link that looks like it goes somewhere else, a reversed file extension).
const BIDI = /[‪-‮⁦-⁩‎‏؜]/g;

/** Multi-line text from an email, safe to print: newlines kept, tabs expanded, nothing else. */
export function cleanText(value) {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(ESC_SEQUENCE, "")
    .replace(C1_STRING, "")
    .replace(C1_CSI, "")
    .replace(/\t/g, "    ")
    .replace(CONTROLS, "")
    .replace(BIDI, "");
}

/** A single line (subject, name, address, file name): all whitespace runs collapse to one space. */
export function cleanLine(value) {
  return cleanText(value).replace(/\s+/g, " ").trim();
}
