"use strict";

/**
 * Paste handling, injected into the compose editor.
 *
 * The rest of the add-on assumes the compose window holds Markdown source, so
 * rich text has to become Markdown at the point it arrives rather than on the
 * way out. Pasting a styled table gives you a Markdown table you can edit,
 * and everything downstream stays unchanged.
 *
 * Depends on the globals `TurndownService` and `turndownPluginGfm`, and on
 * `pastedUrl` / `linkMarkdown` from src/link.js and `EMPHASIS_MARKERS` /
 * `emphasisMarkdown` from src/emphasis.js, which the compose script
 * declaration loads first.
 */

/**
 * Elements that carry meaning Markdown can express. If a paste contains none
 * of them there is nothing to convert, and the editor's own plain text paste
 * does a better job than a round trip through Turndown would.
 */
const FORMATTING_SELECTOR = [
  "a[href]", "img", "b", "strong", "i", "em", "code", "pre", "blockquote",
  "ul", "ol", "li", "table", "h1", "h2", "h3", "h4", "h5", "h6", "hr",
  "s", "del", "strike",
].join(",");

const turndown = new TurndownService({
  headingStyle: "atx",
  hr: "---",
  bulletListMarker: "-",
  codeBlockStyle: "fenced",
  emDelimiter: "*",
});
turndown.use(turndownPluginGfm.gfm);

/**
 * Whether this compose window converts. The add-on can be stood down for a
 * single message, and this flag is the source of truth for that window: a
 * compose script lives exactly as long as its window, whereas the background
 * event page may be terminated between events. The preview popup reads and
 * writes it, and the send path reads it, through the messages below.
 */
let active = true;

browser.runtime.onMessage.addListener((message) => {
  if (message?.type === "mdc:get") {
    return Promise.resolve({ active });
  }
  if (message?.type === "mdc:set") {
    active = message.active !== false;
    return Promise.resolve({ active });
  }
});

/**
 * Convert clipboard HTML to Markdown source.
 *
 * @param {string} html The clipboard's `text/html` flavour.
 * @returns {string} Markdown, or an empty string if the paste carries no
 *   formatting worth converting.
 */
function markdownFromClipboard(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  if (!doc.body.querySelector(FORMATTING_SELECTOR)) return "";
  return turndown.turndown(doc.body).trim();
}

/**
 * Render Markdown source as editor HTML.
 *
 * Line breaks become `<br>` and leading spaces become non-breaking spaces,
 * because the editor collapses ordinary ones. src/source.js reverses both when
 * the message is sent.
 *
 * @param {string} markdown
 * @returns {string}
 */
function markdownToEditorHtml(markdown) {
  return markdown
    .split("\n")
    .map((line) =>
      line
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/^ +/, (spaces) => "&nbsp;".repeat(spaces.length)),
    )
    .join("<br>");
}

/** Elements and attributes removed from a raw paste: anything that can act. */
const RAW_REMOVED_SELECTOR = [
  "script", "style", "iframe", "frame", "object", "embed", "link", "meta",
  "base", "form", "input", "button", "textarea", "select",
].join(",");

/**
 * Prepare clipboard HTML to be sent as it stands.
 *
 * The markup comes from whatever page was copied, so active content is
 * stripped. What is left is wrapped in `.mdc-raw`, which the send path passes
 * through untouched (PRESERVED_SELECTOR in src/source.js).
 *
 * @param {string} html The clipboard's `text/html` flavour.
 * @param {string} id A temporary id, so the wrapper can be found once inserted.
 * @returns {string} The wrapper's HTML, or an empty string if nothing is left.
 */
function rawHtmlFromClipboard(html, id) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const element of doc.body.querySelectorAll(RAW_REMOVED_SELECTOR)) {
    element.remove();
  }
  for (const element of doc.body.querySelectorAll("*")) {
    for (const { name, value } of [...element.attributes]) {
      if (
        name.startsWith("on") ||
        /^\s*(javascript|vbscript):/i.test(value)
      ) {
        element.removeAttribute(name);
      }
    }
  }
  if (!doc.body.innerHTML.trim()) return "";
  return `<div class="mdc-raw" id="${id}">${doc.body.innerHTML}</div>`;
}

/**
 * Pass-through applies to top-level elements only, so a wrapper the editor
 * placed inside a paragraph is moved out to sit just after it.
 */
function hoistRawBlock(id) {
  const block = document.getElementById(id);
  if (!block) return;
  block.removeAttribute("id");

  let top = block;
  while (top.parentNode && top.parentNode !== document.body) top = top.parentNode;
  if (top !== block && top.parentNode === document.body) top.after(block);
}

/** Set by Ctrl+Alt+V for the one paste it starts. */
let rawPaste = false;

document.addEventListener(
  "paste",
  (event) => {
    if (rawPaste) {
      rawPaste = false;
      const html = event.clipboardData?.getData("text/html");
      // A clipboard with no HTML is an ordinary paste.
      if (!html) return;

      const id = `mdc-raw-${Date.now()}`;
      const raw = rawHtmlFromClipboard(html, id);
      event.preventDefault();
      if (!raw) return;
      // execCommand keeps the paste on the editor's undo stack.
      document.execCommand("insertHTML", false, raw);
      hoistRawBlock(id);
      return;
    }

    if (!active) return;

    // A URL pasted over a selection turns that selection into the link text.
    // This runs first because a link copied from a browser also arrives as an
    // <a> element in the text/html flavour, and the conversion below would
    // insert that in place of the selection.
    const url = pastedUrl(event.clipboardData?.getData("text/plain") ?? "");
    const link = url && linkMarkdown(window.getSelection()?.toString() ?? "", url);
    if (link) {
      event.preventDefault();
      document.execCommand("insertHTML", false, markdownToEditorHtml(link));
      return;
    }

    const html = event.clipboardData?.getData("text/html");
    if (!html) return;

    const markdown = markdownFromClipboard(html);
    if (!markdown) return;

    event.preventDefault();
    // execCommand keeps the paste on the editor's undo stack, so Ctrl+Z
    // behaves the way it does for any other paste.
    document.execCommand("insertHTML", false, markdownToEditorHtml(markdown));
  },
  true,
);

/**
 * Ctrl+B and Ctrl+I write Markdown emphasis instead of applying the editor's
 * own bold and italic, which the send path would drop. See src/emphasis.js.
 */
document.addEventListener(
  "keydown",
  (event) => {
    if (!active) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) {
      return;
    }
    const marker = EMPHASIS_MARKERS[event.key.toLowerCase()];
    if (!marker) return;

    // Stop Thunderbird's key binding from also applying the formatting.
    event.preventDefault();
    event.stopPropagation();

    const selection = window.getSelection();
    if (!selection) return;

    // With nothing selected, an empty pair goes in and the cursor sits
    // between the markers, ready to type.
    if (selection.isCollapsed) {
      document.execCommand("insertText", false, marker + marker);
      for (let i = 0; i < marker.length; i++) {
        selection.modify("move", "backward", "character");
      }
      return;
    }

    const replacement = emphasisMarkdown(selection.toString(), marker);
    if (replacement === null) return;
    // execCommand keeps the change on the editor's undo stack.
    document.execCommand("insertText", false, replacement);
  },
  true,
);

/**
 * Ctrl+Alt+V pastes the clipboard's HTML as it stands, to be sent unchanged.
 * Handling the key here keeps the user gesture the clipboard read needs; the
 * paste listener above does the inserting.
 */
document.addEventListener(
  "keydown",
  (event) => {
    if (!event.ctrlKey || !event.altKey || event.shiftKey || event.metaKey) {
      return;
    }
    if (event.key.toLowerCase() !== "v") return;

    event.preventDefault();
    event.stopPropagation();

    rawPaste = true;
    if (!document.execCommand("paste")) rawPaste = false;
  },
  true,
);
