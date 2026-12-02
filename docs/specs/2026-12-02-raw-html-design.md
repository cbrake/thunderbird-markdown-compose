# Send finished HTML as it stands

## Problem

Some messages carry HTML that is already finished, such as an invoice generated
by a script and saved as a draft. The add-on treats the whole compose body as
Markdown source, so today the only way to send such HTML is to switch
conversion off for the window.

## Goal

Any top-level element with the class `mdc-raw` is passed through on send,
exactly like a quoted reply or a signature.

## Design

`.mdc-raw` joins `PRESERVED_SELECTOR` in `src/source.js`. Segmenting, preview
(sandboxed frame), and send need no other change. Matching stays top-level
only, like the existing pass-through elements.

## Out of scope

- Editing inside a raw block as Markdown. Text typed inside it is sent as HTML.
- Nested `.mdc-raw` elements below the top level.
- Pasting clipboard HTML into a `.mdc-raw` block. See `IDEAS.md`.
