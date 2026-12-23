---
title: Native mathematical expressions in EmDash
type: rfc
status: proposed
authors:
  - Kaavya Iyer (@CacheMeOwside)
champion: Kaavya Iyer (@CacheMeOwside)
sponsor:
discussions:
  - https://github.com/emdash-cms/emdash/discussions/323
  - https://github.com/emdash-cms/emdash/discussions/4767
created: 2026-12-01
---

# Native mathematical expressions in EmDash

## Summary

Add readable mathematical expressions, such as fractions and equations, to EmDash's rich-text content. Authors describe the mathematics using typed commands, and the editor turns those commands into a formatted expression. Authors can edit it in either the admin editor or the frontend visual editor.

The proposal uses **Temml**, a library that converts those commands into **MathML**, the markup browsers use to display mathematics. When content is saved, the server converts each equation once and stores the MathML next to the original commands. Public pages output the stored MathML, so visitors download no math JavaScript, and the server runs no math library per request. EmDash adds no math CSS or fonts by default; sites that want more consistent typography can add Temml's stylesheet and a math font. EmDash keeps the original commands so authors can edit them later. The editors load Temml when they need to show previews.

Before equations can be created, a separate release makes EmDash's editors and tools keep content objects they do not recognize, so software from that release onward does not delete equations it cannot display. This also fixes a current loss of unrecognized inline objects.

## Problem and user case

An author writing a technical or educational article needs fractions, exponents, integrals, and similar notation to appear as readable mathematics. Typing `x^n` into EmDash currently leaves ordinary text, including the caret character, rather than displaying the n as a mathematical exponent. There is no built-in equation object that an author can insert, preview, and reopen for editing.

Adding a renderer alone would not solve this. EmDash stores rich text as structured JSON called **Portable Text**. When an author opens content, each of EmDash's two editors (the admin editor and the frontend visual editor) converts that JSON into its own editable document; saving converts it back. Both editors currently omit unrecognized objects embedded within paragraphs during that conversion. An equation stored as a new object could therefore disappear when an author edits the surrounding prose and saves.

Equation support must cover storage, both editors, and public rendering. The same source must remain intact when an author edits nearby text, saves and reopens the content, or moves between the admin editor and frontend visual editor. The upgrade consequences of introducing a new object type are explained under [Compatibility and migration](#compatibility-and-migration).

## How authors write mathematics

TeX and LaTeX provide text notation for describing how mathematics should look. For example, `\frac{1}{2}` means “draw a fraction with 1 above 2.” The command `\frac` requests a fraction, and the two pairs of braces contain its numerator and denominator. The typed notation is called the **source**. Temml turns that source into MathML, which the browser displays as the visible fraction.

The editor also needs to distinguish mathematical source from ordinary prose. Authors do this with opening and closing markers, called **delimiters**. This proposal uses two pairs:

- `\(` starts mathematics within a sentence, and `\)` ends it. This is called an **inline equation**.
- `\[` starts mathematics in a separate block, and `\]` ends it. This is called a **display equation**.

Each marker consists of two characters: a backslash followed by a parenthesis or square bracket. The markers tell the editor where the mathematics belongs; the text between them describes what to draw.

### Why dollar signs remain ordinary text

Some mathematical editors use dollar signs as markers: `$...$` means inline mathematics, and `$$...$$` means a separate equation block. An editor following that convention searches for an opening dollar sign and a closing dollar sign and treats the text between them as mathematical source.

That convention is unsuitable as an automatic rule in a general-purpose CMS. In `Prices range from $5 to $10`, the two currency symbols could be interpreted as a pair of math markers, causing the editor to treat `5 to ` as mathematics. The author intended prices, not an equation.

EmDash therefore leaves both `$` and `$$` as ordinary text. The proposed `\(...\)` and `\[...\]` combinations are less likely to occur in everyday prose and let authors deliberately mark mathematics. They are also established mathematical delimiters supported by [Temml's auto-render extension](https://temml.org/docs/en/administration).

## Example

An author types this sentence directly into the editor:

```text
Half the amount is \(\frac{1}{2}\) of the total.
```

Here, `\(` starts the mathematical expression, `\frac{1}{2}` describes the fraction, and `\)` ends it. After the author enters the closing marker, the editor displays a formatted one-half fraction within the sentence. The markers and command are no longer shown as ordinary prose. Opening the fraction for editing restores its source, `\frac{1}{2}`.

To put the same fraction in a separate equation block, the author types:

```text
\[\frac{1}{2}\]
```

After publication, the page contains the formatted fraction. The visitor does not need a rendering script or an external math-rendering service. If an expression cannot be rendered, the page displays its source as plain text and still renders the surrounding article. The author can reopen that source to correct it.

## Terms used in this proposal

| Term                      | Meaning here                                                                                                                                                                                                                  |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TeX                       | A typesetting system and language whose mathematical notation is used here. EmDash will not run a TeX executable.                                                                                                             |
| LaTeX                     | A document preparation system built on TeX. This proposal uses its mathematical expression syntax, such as `\frac{x}{2}`, rather than complete documents. See the [LaTeX introduction](https://www.latex-project.org/about/). |
| Source                    | The notation an author types to describe an equation. For example, `\frac{x}{2}` is source for a fraction with x above 2.                                                                                                     |
| Temml                     | The proposed library for converting supported TeX/LaTeX-style expressions to MathML. See [Temml](https://temml.org/).                                                                                                         |
| MathML                    | Markup that describes mathematical structure. Current versions of Chrome, Firefox and Safari display it natively, and assistive technologies can read it. Screen-reader support still needs testing.                          |
| Inline / display equation | An inline equation is part of a sentence. A display equation is a standalone block and may contain multiple aligned lines or a matrix.                                                                                        |
| Portable Text             | The structured JSON format EmDash uses to store rich-text content, as a list of blocks such as paragraphs.                                                                                                                    |
| Span                      | A run of plain text inside a paragraph, with optional marks such as bold.                                                                                                                                                     |
| Key                       | A short identifier, stored as `_key`, on each Portable Text object.                                                                                                                                                           |
| TipTap / ProseMirror      | TipTap is EmDash's editor framework. It uses ProseMirror to represent documents as objects called nodes and to apply changes called transactions.                                                                             |
| Converter                 | Code that turns stored Portable Text into an editor's document when content is opened, and back into Portable Text when it is saved. Core also converts Portable Text to and from Markdown.                                   |
| Mark                      | An annotation for formatting text, such as bold, italic, or a link. Mathematical formatting is instead written in the equation source.                                                                                        |

## Goals

- Insert and edit inline and display equations in both EmDash editors.
- Preserve equation source when content is edited, copied, moved, saved, reopened, or read and written as Markdown by the CLI, the API client or MCP, including by clients that cannot display equations.
- Convert equations to MathML on the server when content is saved, so public pages output stored markup without adding math-rendering logic, per-request rendering or extra database queries.
- Load editor preview code on demand rather than adding it to the editor's initial JavaScript download.
- **Accessibility (TBD):** Explore keyboard-only equation editing, translated controls, and how published equations work with screen readers.
- Keep content recoverable when a preview, render, or save fails.

## Non-goals

- Complete LaTeX documents, pagination, bibliographies, or PDF compilation.
- Calculating answers, simplifying expressions, solving equations, or drawing graphs. For example, EmDash displays `x + x` as written rather than simplifying it to `2x`.
- A visual equation-building keyboard in the initial implementation; the proposed input is source text with a preview. A visual equation builder can be proposed separately if authors need one.
- Interpreting `$...$` or `$$...$$` as math, whether newly typed or already stored.
- Automatically turning text in existing articles into formatted equations. For example, an article written before this feature may contain `\(x + y\)` as literal text. Opening that article after an upgrade must leave the text unchanged. Converting math in existing or imported content, including other syntaxes used by WordPress math plugins, is also out of scope; a later opt-in tool could do it with the author's review.
- Automatically numbering equations or creating references from one equation to another.
- Letting authors define a shorthand command in one equation and reuse it in other equations. For example, an author might define `\R` to mean the symbol for real numbers and expect `\R` to work in every later equation. This proposal does not support carrying such definitions between equations. Each equation is rendered independently, so editing or moving one cannot change how another is displayed.
- A Markdown notation for creating equations through the CLI, the API client or MCP, such as ` ```math ` fenced blocks or ``$`...`$``. These clients can already create equations by sending Portable Text, and the Markdown conversion preserves existing equations as comments. A notation needs its own escaping rules so that existing text stays unchanged, and can be proposed separately.
- Equation support in `text` fields, or in any other field that accepts Markdown. A `text` field is edited in a plain textarea and stored as a string, not as Portable Text, even when its admin input asks for Markdown or the site renders its value as Markdown. This does not cover the Markdown conversion that the CLI, the API client and MCP apply to rich-text fields; [Compatibility and migration](#compatibility-and-migration) requires that conversion to preserve equations.

## Detailed design

### Store source as an equation object

Generated MathML is unsuitable for editing. Store the original source as the authoritative value, so the author can reopen it, and store the MathML generated from it for display. The proposed Portable Text format has two object types: `mathInline` for an equation among a paragraph's children, and `mathBlock` for a standalone equation.

The following example stores “The result is”, an inline equation, and a full stop in one paragraph, followed by a display equation:

```json
[
	{
		"_type": "block",
		"_key": "paragraph-1",
		"style": "normal",
		"children": [
			{ "_type": "span", "_key": "text-1", "text": "The result is " },
			{
				"_type": "mathInline",
				"_key": "equation-1",
				"latex": "x^n",
				"mathml": "<math>…</math>"
			},
			{ "_type": "span", "_key": "text-2", "text": "." }
		],
		"markDefs": []
	},
	{
		"_type": "mathBlock",
		"_key": "equation-2",
		"latex": "\\int_0^1 x^2\\,dx = \\frac{1}{3}",
		"mathml": "<math display=\"block\">…</math>"
	}
]
```

The `latex` field holds the source without the enclosing `\(...\)` or `\[...\]` markers. Preserve its whitespace and command spelling; do not rewrite or simplify the expression. The object type determines whether it is inline or standalone, so a separate display-mode field is unnecessary.

The `mathml` field holds the MathML that the server generated from `latex`. Only the server writes it: whenever content data is stored, Core discards any `mathml` and `mathmlGenerator` the client sent and regenerates them from `latex`. `latex` remains the source of truth, so `mathml` can be regenerated at any time, for example after a Temml upgrade. If the source cannot be converted, the server stores the equation without `mathml`.

The server also stores `mathmlGenerator` with `mathml`, identifying the Temml version and settings that produced it. Both fields are server-owned. Today the server stores any object a writer sends, so the content API accepts an equation object with an arbitrary `mathml` and `mathmlGenerator` from any role that can create content, including Contributor. Planted MathML that passes a sanitizer can still differ from its source. Editors display the source, so a reviewer would approve `x^2` while the public page shows text that the contributor chose. The generator label could also be forged to name an accepted Temml version.

Starting with the preservation release, every write path therefore removes `mathml` and `mathmlGenerator` from each incoming `mathInline` and `mathBlock` and keeps the object's other fields, including fields it does not recognize. The preservation release has no Temml, so it stores the source only. The equation release then generates both fields on the server. Content stored by earlier releases can already contain planted values, so installing the equation release regenerates every existing equation once, as described under [Compatibility and migration](#compatibility-and-migration). Every place that outputs stored MathML still passes it through a strict MathML allowlist sanitizer first, as described under [Security and privacy](#security-and-privacy).

The type names describe the content rather than the rendering library, so changing renderers does not require renaming stored data, and `latex` names the notation of the source. Later format changes are additive: they may add optional fields, but never change the meaning of an existing field. A change that cannot be made this way requires a new `_type`. An older editor may not know a field added later, so editors and converters must keep unrecognized fields on an equation unchanged when they save, just as the [preservation release](#compatibility-and-migration) keeps unrecognized objects.

Every equation has a Portable Text `_key`, unique within its field. Editors keep an equation's key wherever they already keep block keys, and inserted or copied equations get new keys. Keys follow existing Portable Text behavior, so they can still change, for example when the frontend visual editor assigns new keys to every block on save. The server does not check that Portable Text keys are present or unique, so an API client can send duplicates; equations follow the same rule as other Portable Text objects.

EmDash's exported TypeScript types must allow equations alongside text spans in paragraph children. Core must validate the equation fields and source limits, and generate `mathml`, when accepting content through any supported save or import path. The numeric limits are still to be determined under [Security and privacy](#security-and-privacy) and [Performance](#performance). Interfaces are in [Appendix A.1](#a1-stored-objects), [A.2](#a2-paragraph-child-type-and-type-guard) and [A.6](#a6-editor-nodes).

### Delimiters for entering equations

A **delimiter** marks where an expression starts or ends. Recognize these pairs in both editors:

| Start | End  | Meaning                      | Example                  |
| ----- | ---- | ---------------------------- | ------------------------ |
| `\(`  | `\)` | Inline equation within prose | `The result is \(x^n\).` |
| `\[`  | `\]` | Standalone display equation  | `\[\sum_{i=1}^{n} i\]`   |

Dollar signs are not recognized as markers, for the currency ambiguity explained under [Why dollar signs remain ordinary text](#why-dollar-signs-remain-ordinary-text).

EmDash must recognize the marker pairs while the author types in its editors. Temml's auto-render extension scans HTML for markers; it does not implement this editing interaction. Public pages output the stored MathML rather than scanning prose for markers.

Recognize an expression only after its matching closing delimiter is entered. Until then, preserve the input as text. Conversion must be one undoable change. If the source is invalid, exceeds limits, or appears in an unsupported location, retain the typed text rather than deleting or partially converting it. A display expression must also satisfy the placement rules below; how to handle surrounding prose in the same paragraph remains open ([question 3](#open-questions)).

Preserving the input as text also means existing input rules must not change it before the closing delimiter is typed. Both editors register TipTap input rules that rewrite text as it is typed: smart typography turns `^2` into `²`, `--` into `—`, `(c)` into `©` and straight quotes into curly quotes, the bold and italic shortcuts turn `**b**` and `*b*` into bold and italic text, and the admin editor turns Markdown-style links into links [E1]. Without a guard, typing `\(f(c) = 0\)` would turn `(c)` into `©`, so the stored source no longer means what the author typed.

Guard every input rule in both editors so it finds no match while the cursor is inside an unclosed `\(` or `\[`. TipTap calls each rule's `find` with the text of the current paragraph before the cursor plus the typed character. Replace each rule's `find` with a function that returns no match when that text contains `\(` or `\[` without a matching `\)` or `\]` after it, and otherwise runs the original `find`. Typing, Enter and the end of IME composition all reach `find`, so one guard covers them. Apply the guard through a shared helper to every extension that adds input rules, including extensions added later, rather than to smart typography alone. Outside an unclosed delimiter, input rules behave as they do today. See [Appendix A.5](#a5-input-rule-guard).

The guard has known limits. TipTap passes `find` at most the 500 characters before the cursor, so an unclosed expression longer than that is not protected. Paste rules and automatic link detection do not run through input rules and need their own handling, which belongs to the open paste rules below.

Do not recognize delimiters inside inline code, code blocks, or the separate equation source input. Do not scan existing content for conversion when it is opened, saved, or rendered. Delimiters are a shortcut for authors who know LaTeX. Both editors must also provide **Insert inline equation** and **Insert display equation** commands in their slash menus. Each command opens a source input at the cursor, so authors do not need to know the delimiters or type a backslash, which requires a modifier key on some keyboard layouts, such as German and French. The document does not change until the author applies the source: **Apply** inserts the equation as one undoable change, and **Cancel** closes the input without changing the document. Autosave and other people in a co-editing session therefore never see an empty equation. A display equation is inserted as its own block under the placement rules below.

Pasted delimiter text, literal use of the marker pairs in ordinary prose, and undoing a conversion need explicit rules so automatic recognition does not surprise authors. Those rules remain open; recognition must not be extended to those cases implicitly.

### Preview and edit an equation

The rendered equation is one selectable object in the document, called an **atomic node** in TipTap. Authors edit its source in a separate control rather than typing into the generated fraction or integral. Reuse existing admin UI components and provide equivalent controls in the frontend visual editor without loading the admin application there.

The insertion commands open this control with an empty input. For an existing equation, opening its editing control copies the source into an input without the delimiters. Typing updates the preview but leaves the document unchanged. **Apply** changes the document in one transaction, so one Undo restores the previous equation. **Cancel** leaves it unchanged. Both actions return keyboard focus to the equation or its insertion point. Undo within the source input must not add an undo step to the surrounding document for every character typed.

Applying is not the same as saving. Apply updates the editor's local document; EmDash's existing save or autosave mechanism then stores it on the server. Moving focus from the document to the equation control must not trigger a save of unfinished input.

The proposed controls handle these states:

| Situation                                          | Behavior                                                                                                           |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Preview code is loading                            | Keep the source input editable, announce loading to screen readers, and allow cancellation.                        |
| Source renders successfully                        | Show the preview and enable Apply.                                                                                 |
| Source is malformed or uses an unsupported command | Keep the input, show a translated error, and disable Apply.                                                        |
| Preview code fails to load                         | Keep the input and existing equation; offer retry or cancel.                                                       |
| A saved equation cannot be rendered                | Display its source as plain text and let the author open it for correction.                                        |
| The server rejects or fails to save content        | Retain the local edit and use the editor's existing unsaved-content and error handling. Do not report it as saved. |

Delimiter conversion leaves invalid source as text, and disabling Apply prevents an invalid edit from replacing an existing equation. APIs, imports and Temml upgrades can still produce equations that fail conversion. Content containing them can be saved and published: each save reports the failed equations, the editors mark them so the author can correct them, and public pages display their escaped source. Blocking publication would hold back a whole entry over one equation, including entries nobody edited after a Temml upgrade and scheduled entries with no author present to see the error.

### Where equations can appear

Inline equations are allowed in paragraphs, headings, list-item paragraphs, and blockquotes. Display equations are allowed only as top-level blocks, alongside paragraphs rather than inside a list, quote, or table.

Table cells need separate handling: the admin editor has table validation and conversion code, while the frontend visual editor shows tables as read-only placeholders. This proposal therefore excludes equations in table cells. Both the table restriction and the top-level-only rule for display equations can be lifted later by a separate proposal without changing stored content.

Equations are also allowed in rich-text fields nested inside `blocks` fields, which use the same admin editor and converters as the main body. Sites render those blocks with their own components, so nested equations appear only when that component renders its rich text with EmDash's `PortableText` component; the site documentation must say so.

Under these restrictions, inserting, moving, or pasting an equation into an unsupported location must be rejected without changing the original content. If an import or API has already stored an equation in an unsupported location, such as a table cell, retain it and explain why it cannot be edited there. Saving another field, such as the title, must not rewrite the unsupported body.

Authors insert equations with the insertion commands or by typing the delimiter pairs described above. Rendered equations copied from other applications, such as web pages, are not recognized as equations. How pasted delimiter text is handled remains open ([question 3](#open-questions)). Plain LaTeX can be pasted into the source input. Copying equations within or between EmDash editors that support this format must preserve their source and give the copies new keys.

### Compatibility with existing editor features

An author may select a whole paragraph containing prose and an equation, then press Bold. That action should format the prose without changing the equation. Mathematical styling belongs in its source: `\mathbf{x}` produces a bold mathematical x, `\mathit{x}` an italic x, `x_i` a subscript, and `x^2` a superscript. Temml supports these forms; see its [supported functions](https://temml.org/docs/en/supported).

The proposed rule is that ordinary bold, italic, underline, strike, inline-code, subscript, superscript, and link marks do not attach to equations. An equation-only selection disables those controls. With the cursor beside an equation, formatting still applies to subsequently typed prose. Clear formatting removes prose marks, not commands such as `\mathbf` inside an equation.

The table describes the proposed interaction with each existing editor feature. “Both” means the admin editor and frontend visual editor, whose controls are not identical. References E1–E7 below the table identify the relevant implementation files.

| Existing feature                                                     | Available editor and code reference                                                                                                                  | Proposed compatibility rule                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bold, italic, underline, strikethrough                               | Both; formatting commands in the toolbar and the menu shown next to selected text [E1, E2].                                                          | Apply only to selected text spans. A mixed text/equation selection leaves the equation's source and presentation unchanged. Disable these controls for an equation-only selection.                                                                                                                                                                                                                                                 |
| Subscript and superscript                                            | Both; More formatting menus and registered extensions [E1, E2].                                                                                      | Do not raise/lower the entire equation using text marks. Use source notation such as `x_i` or `x^2` for mathematical subscripts and superscripts.                                                                                                                                                                                                                                                                                  |
| Inline code                                                          | Both [E1, E2].                                                                                                                                       | Do not wrap an equation in a code mark. Literal TeX in code-marked text remains literal; do not auto-render it.                                                                                                                                                                                                                                                                                                                    |
| Links, link removal, link input rules/autolinking                    | Both support links and automatic linking; admin also recognizes Markdown-style links [E1, E2].                                                       | Link surrounding text only. Equations must not become part of a rich-text link or cause source text to be interpreted as a URL. Commands that create links within equation source remain subject to the Temml `trust: false` setting described under Security and privacy.                                                                                                                                                         |
| Clear formatting                                                     | Both; removes named formatting marks, with link removal handled separately [E1, E2].                                                                 | Remove formatting from selected prose without deleting equations, or removing math commands. Preserve the existing distinction between clearing formatting and removing links.                                                                                                                                                                                                                                                     |
| Paragraph and headings H1–H6; Turn into                              | Both [E3].                                                                                                                                           | Preserve inline equations when changing a paragraph to a heading or a heading to a paragraph. Allow typography appropriate to heading size, but do not inherit heading bold or quote italics as mathematical font commands. Do not turn a selected display equation into a text block implicitly.                                                                                                                                  |
| Bullet/numbered lists and blockquotes                                | Both; container rules differ between implementations [E1, E3].                                                                                       | Inline equations travel with their paragraph when adding or removing a list or quote, changing indentation, or changing list type. Keep display equations top-level; reject unsupported nesting without losing content.                                                                                                                                                                                                            |
| Continue/restart list numbering                                      | Admin has explicit controls [E4].                                                                                                                    | Change list numbering only, retaining equation source. No equation numbering is implied.                                                                                                                                                                                                                                                                                                                                           |
| Text alignment                                                       | Both menus expose left, center, right; the admin also defines a justify shortcut [E1, E2, E4].                                                       | Align the containing paragraph or heading, including its inline equation. Default display equations are centered; text-alignment controls leave standalone equations centered. If a selection contains paragraphs and standalone equations, align only the paragraphs.                                                                                                                                                             |
| Code blocks and language selection                                   | Both [E1, E3].                                                                                                                                       | TeX inside a code block is literal text. Reject the **Turn into → Code block** command if it would replace any equation in the selected content with plain text; do not partially transform the selection. Any future conversion to literal source must be explicit and undoable.                                                                                                                                                  |
| Tables, cell formatting, resizing and table clipboard operations     | Admin has editable tables and safety checks; visual editing uses a read-only table placeholder [E5].                                                 | Under the placement rules, table cells do not accept equations. Reject insertion, movement, or pasting structured equation objects into cells without losing source. Retain equations that an import or API already stored in table cells. A matrix inside a math expression is distinct from an EmDash table.                                                                                                                     |
| Hard breaks, Enter, paragraph split/join                             | Both through their base editing extensions [E1].                                                                                                     | Treat the equation as a single object when inserting line breaks; do not insert a line break into its stored source. Splitting/joining text blocks must retain the equation. Authors enter multiline equations in the source field, rather than pressing Enter inside the rendered equation.                                                                                                                                       |
| Slash menu and Markdown-style input rules                            | Both; available commands differ [E1, E6].                                                                                                            | Recognize completed `\(...\)` and `\[...\]` pairs in supported locations. Add the **Insert inline equation** and **Insert display equation** commands. Existing heading/list/link/code shortcuts must not run inside the equation source field, or in prose between an opening delimiter and its closing delimiter. Leave `$` and `$$` as ordinary text.                                                                           |
| Smart typography                                                     | Both automatically replace some punctuation, such as straight quotes with curly quotes [E1].                                                         | Disable rich-text typography processing in the source field, and guard it in prose while a delimiter is unclosed, as described under [Delimiters for entering equations](#delimiters-for-entering-equations). Preserve quotes, hyphens, backslashes, underscores, braces, and other syntax exactly. Do not convert typed source into typographic substitutions.                                                                    |
| Images and captions                                                  | Both provide image interactions; admin also supports upload/drop paths [E1, E6].                                                                     | Equations can coexist as neighboring content. Image alignment, links, alt text, and caption controls do not modify equations. Existing plain-text caption and alt-text fields do not gain structured math support through this RFC.                                                                                                                                                                                                |
| HTML, embeds, galleries, video and plugin blocks                     | Admin supplies these insertion paths; visual editing has HTML and generic block placeholders rather than equivalent editing for every type [E1, E6]. | Keep these as separate objects. Do not scan their raw HTML, attributes, URLs, or captions for TeX. Inserting adjacent content preserves equations. Plugins that modify documents must preserve equation source and keys and obey the same placement and formatting rules.                                                                                                                                                          |
| Reusable-section insertion                                           | Admin [E6].                                                                                                                                          | Preserve equation source and give inserted copies unique keys. Reject insertion of a reusable section if it places equations in unsupported locations, such as table cells, rather than dropping those equations.                                                                                                                                                                                                                  |
| Block selection, duplicate, move, delete and drag/drop               | Admin has dedicated block commands/menu; both use ProseMirror selection and editing [E4].                                                            | Authors can deliberately delete or replace equations and undo that action. Display equations may move only to supported top-level positions.                                                                                                                                                                                                                                                                                       |
| Copy, cut and paste                                                  | Both; admin has additional table/pasted-block handling [E1, E5].                                                                                     | Copying an equation as structured editor content preserves its source; pasted copies get fresh keys. External formatting must not introduce marks onto math. A **Copy source** action copies the stored LaTeX text, never text extracted from the rendered equation. When a selection is copied to another application, each equation becomes `\(source\)` or `\[source\]` in the plain-text clipboard rather than being left out. |
| Undo/redo and formatting shortcuts                                   | Both; admin overrides block/alignment shortcuts [E1, E4].                                                                                            | Commands invoked by keyboard obey the same rules as menus. Delimiter conversion and Apply are each one undoable change; Cancel makes none. Formatting shortcuts while the source field has focus must not format the outer document.                                                                                                                                                                                               |
| Word/character counts and reading-time display                       | Admin [E1].                                                                                                                                          | Count prose without counting stored MathML or TeX commands as ordinary prose. Equations add zero words or characters to prose counts and do not increase estimated reading time. Do not derive these counts from equation previews.                                                                                                                                                                                                |
| Focus/distraction-free presentation and contextual controls          | Admin supports document and field editing layouts; both editors show controls next to selected content [E1, E2].                                     | Equation controls must remain keyboard reachable, restore focus correctly, and work without the main toolbar. Changing the editor layout must not change equation source.                                                                                                                                                                                                                                                          |
| Save/autosave, saving when focus leaves the visual editor, revisions | Both have existing save behavior; the visual editor avoids saving on some focus changes within its controls [E1, E7].                                | Moving focus from the document to an equation control must not save unfinished source or lose an edit. A completed delimiter conversion or **Apply** updates the local document; the existing save mechanism must still confirm that the server stored it. Revisions retain source and keys.                                                                                                                                       |
| Co-editing                                                           | Admin; off by default.                                                                                                                               | Each equation syncs as one object whose source is a single value. If two people apply changes to the same equation at the same time, both see the same result, but only one change is kept. If one person deletes an equation while another edits it, the deletion is kept.                                                                                                                                                        |
| Read-only/unsupported-content states                                 | Both have read-only or unsupported-content handling [E1, E5].                                                                                        | Equations render without allowing insertion, editing, or deletion in read-only mode. If another block cannot be edited, saving other fields must still preserve equations in the original body.                                                                                                                                                                                                                                    |

These rules cover built-in editor features. Additional formatting introduced by plugins needs validation against the same source, placement, and preservation rules.

#### Implementing the formatting rule

Treating an equation as one selectable object does not prevent formatting marks from being applied to it. In ProseMirror, a node's `marks` setting controls marks allowed _inside_ that node, not marks attached to the node itself. Setting `atom: true` and `marks: ""` is therefore insufficient.

Protection must cover inserting an equation while Bold is active, toolbar and keyboard commands, selections containing prose and equations, paste, changes made by plugins, and conversion to and from Portable Text. User commands must skip equations while formatting selected prose. Marks that imports or code attach to equations are removed when the content is saved; the equation source is kept.

The admin editor stores each text span's key as a hidden mark. Removing user-visible formatting must not remove that mark.

HTML and CSS can reintroduce formatting even when stored marks are correct. For example, wrapping an equation in `<strong>` because the prose on both sides is bold can change its appearance. Keep equations outside prose-formatting wrappers and test inherited styles from headings, quotes, links, underlined text, dark mode, and themes. Equations may follow the surrounding font size and color, but mathematical bold and italic styling must come from their source.

#### Editor implementation references

- **E1:** [Admin shared schema](../packages/admin/src/portable-text/schema.ts) and [converter](../packages/admin/src/portable-text/convert.ts), also used by co-editing; [admin editor extensions, toolbar, counters and shortcuts](../packages/admin/src/components/PortableTextEditor.tsx); [visual-editor registration, placeholders and saving](../packages/core/src/components/InlinePortableTextEditor.tsx).
- **E2:** [Visual bubble menu and formatting commands](../packages/core/src/components/inline-bubble-menu.tsx); admin `MoreFormattingMenu` and selection toolbar in E1.
- **E3:** [Admin text block types and transforms](../packages/admin/src/components/editor/blockTypes.ts); [visual text block types](../packages/core/src/components/inline-block-types.ts).
- **E4:** [Admin block menu](../packages/admin/src/components/editor/BlockMenu.tsx), [block commands](../packages/admin/src/components/editor/BlockCommands.ts); admin `BlockFormatShortcuts` in E1.
- **E5:** [Table actions](../packages/admin/src/components/editor/TableActions.ts), [cell safety](../packages/admin/src/components/editor/TableCellSafety.ts), [clipboard](../packages/admin/src/components/editor/TableClipboard.ts), [table converters](../packages/admin/src/portable-text-table.ts); visual `TableBlockNode` in E1.
- **E6:** Admin slash commands, plugin blocks, media and section insertion in E1; [visual slash menu](../packages/core/src/components/inline-slash-menu.tsx) and [image/caption editor](../packages/core/src/components/inline-image.tsx).
- **E7:** [Content editor](../packages/admin/src/components/ContentEditor.tsx) and visual-editor saving when focus changes in E1.

### Convert and render stored equations

EmDash has converter implementations in the admin editor, Core's public conversion API, and the frontend visual editor. Each must explicitly handle the proposed equation objects. Opening content must reconstruct an editable equation from its source and key; saving must preserve its source, including when only neighboring text changes, and keep its key wherever that editor already keeps block keys. A generic placeholder for an unknown block cannot provide that behavior. The Markdown conversion used by the CLI, the API client and MCP, and co-editing, are covered in [Compatibility and migration](#compatibility-and-migration).

Conversion happens when content is saved, not when a page is requested. Content reaches storage through several paths that do not share one handler: the content API used by the editors, the CLI and MCP; co-editing saves; seeds and plugins, which write through `ContentRepository`; draft revisions, written through `RevisionRepository`; revision restore, which copies a stored revision into the entry through `ContentRepository.restoreRevision()` and `restoreDraftRevision()`; and the site transfer import, which writes rows with its own SQL. Conversion must therefore run in one shared function, `prepareContentForStorage()`, called at the entry point of each of those paths rather than in a single route handler. Each entry point calls it before opening a database transaction, so conversion work never holds a write lock: seeds and plugin content writes currently write inside transactions, and SQLite and D1 accept one write at a time. Calling it at the entry point also lets the caller report which equations failed, as [Failure handling](#failure-handling) requires; the repositories that store rows cannot. In the content API, the function runs after `content:beforeSave` plugin hooks, so a plugin cannot change `mathml` after conversion. The function removes any supplied `mathml` and `mathmlGenerator`, runs Temml on each equation's `latex` within the input limits, stores the result, and returns the equations that could not be converted. A restored revision is converted again, because it may predate the equation release or come from a generator that is no longer accepted. If a future write path forgets to call it, the stored MathML is still sanitized on output, so the omission cannot expose readers to unsafe markup. Autosaves resend unchanged equations, so cache conversions in memory per isolate, keyed by Temml version, settings, display mode and source; a cache hit reuses MathML the server generated, never a client's value. Register default Astro components for `mathInline` and `mathBlock` in EmDash's Portable Text renderer. Each component checks that the stored generator is accepted, passes the stored `mathml` through the MathML allowlist sanitizer, and outputs the result; it runs no math library. If an equation has no `mathml`, or its generator is not accepted, the component displays its source as escaped plain text, leaving the rest of the page intact.

```mermaid
flowchart TD
    A[Author completes a delimiter pair] --> B[Editor validates source and placement]
    B --> C[Valid expression becomes an equation object]
    B --> M[Invalid or unsupported input remains text]
    C --> N[Editor loads Temml to show the equation]
    O[Author edits an existing equation source] --> P[Preview and Apply]
    P --> C
    C --> D[Save converts the equation to Portable Text]
    D --> E[Server validates the source]
    E --> Q[Server generates MathML with Temml]
    Q --> R[Success: store source and MathML]
    Q --> S[Failure: store source without MathML]
    R --> F[Reopen content in either editor]
    S --> F
    F --> G[Reconstruct equation from stored source and key]
    R --> H[Astro renders a public page]
    S --> H
    H --> J[MathML from an accepted generator is sanitized and output]
    H --> K[No MathML or unaccepted generator: source displayed as plain text]
    J --> L[Visitor receives the page without math JavaScript, and by default without math CSS or fonts]
    K --> L
```

Editor previews and save-time conversion must accept the same commands and use the same security and input limits. Load Temml in the editor when a completed expression needs rendering or an existing equation is opened for editing. The preview is for the author only; the server never stores MathML sent by an editor. Editors and the revision view display every equation by converting its `latex` with Temml in the browser, including equations that are only being viewed. They never insert stored `mathml` into the page, so the admin does not depend on the public sanitizer, and an editor always shows what the current source produces. Do not add a public script that scans page text for dollar signs or other equation delimiters.

Render inline equations with isolated left-to-right direction, in both editors and on public pages, so surrounding right-to-left text such as Arabic or Hebrew does not reorder around them.

The admin editor and Core are separate packages, and each needs Temml: the admin for previews, and Core for visual-editor previews and save-time conversion. Both must depend on it through the repository's pnpm catalog, so they publish the same version range and previews match public pages. The shared Temml settings and limits must come from one source that both packages can import. Core already depends on the admin package, not the reverse, so that source must be a React-free admin subpath export that Core imports, as it already does for `@emdash-cms/admin/html-block`.

EmDash already permits plugins and sites to supply rendering components. Math defaults must follow those existing override rules. A theme using a different Portable Text renderer must implement the documented equation objects itself, typically by calling the exported helper described below, which sanitizes MathML before returning it. Replacing the public equation component does not automatically replace the preview inside the visual editor; those are separate implementations.

A site or plugin component registered for `mathInline` or `mathBlock` replaces EmDash's renderer and receives the stored object, including `latex` and `mathml`. Outputting `mathml` read directly from the object skips the sanitizer, so overrides must obtain it through the exported helper. An override that converts `latex` itself, for example with another library, is responsible for its own safety settings and limits. Export a helper from `emdash` that returns an equation's sanitized MathML when its generator is accepted, or its escaped source otherwise, so overrides that only change the surrounding markup do not handle sanitizing or escaping themselves. See [Appendix A.3](#a3-render-helper).

Native MathML looks plainer than typeset mathematics in some browsers. Sites that want better typography can add Temml's stylesheet and a math font, such as `Temml-Local.css` or Latin Modern, in their own theme. Verification must check which expression samples display acceptably without them. EmDash does not add math CSS or fonts to public pages by default.

Use EmDash-owned TipTap nodes to control keys, placement, formatting, and preview loading. The official TipTap Mathematics extension is an alternative, but it would still require the EmDash conversion and compatibility work described here.

### Search, revisions, import, and export

Equations introduce objects where some content-processing code expects text. Search must decide what to index, revision comparison must show what changed, and import/export must preserve enough information to edit the equation again.

The proposed search behavior is to index the stored source rather than the stored MathML. Revision comparison should show changes to that source alongside changes to prose. The exact search matching rules and presentation of source changes remain open decisions.

Revision comparison currently treats a paragraph as text only when every child is a span, so a paragraph containing an inline equation is shown as a generic block without its words, and a display equation is shown without its source. Equation support must extend the comparison (`packages/admin/src/lib/revision-diff/normalize.ts`) to show surrounding prose and equation source. Comparison and any change detection must ignore `mathml` and `mathmlGenerator`, which are derived from `latex`. Otherwise regenerating MathML after a Temml upgrade would mark equations as changed although nobody edited them.

Exports must include each equation's type, key, source and MathML. Imports must preserve the type, key and source under the same validation rules as other writes, and regenerate MathML rather than trusting the imported value. Dollar signs remain unchanged. Existing text containing `\(...\)` or `\[...\]` is also not automatically migrated to equation objects; delimiter recognition is an authoring action, not a render-time scan.

## Compatibility and migration

The proposed objects fit in the existing JSON content field without adding a database column. However, adding a new object type affects every editor or tool that reads, changes, and saves that field. Exported TypeScript types and code that assumes every paragraph child is a text span must be updated.

The exported `PortableTextTextBlock.children` type is `PortableTextSpan[]` (`packages/core/src/content/converters/types.ts`). Widening it to include equation objects is a breaking change: site code that reads `child.text` stops compiling. At runtime the type is already inaccurate, because the API accepts paragraph children that are not spans. The proposed approach for 1.x is additive: export a type for inline objects and an `isPortableTextSpan()` type guard, document that `children` can contain non-span objects, and widen `children` in the next major version. Widening it now would require a major version.

Consider a browser tab opened before an EmDash upgrade. After the upgrade, another author adds an equation using the updated editor. The older tab may later load that content but still run editor code that cannot represent the equation. If it drops the unrecognized object and saves the surrounding paragraph, it removes the equation even though the author never chose to delete it. A script that rebuilds paragraphs using only text spans can cause the same loss. An API client that preserves the objects unchanged does not have that particular problem.

Checking the content revision prevents overwriting a newer edit with an older document. It does not solve this case: an older editor can load the latest revision and then discard an object it does not understand. The check runs only when a client sends `_rev`; frontend visual editor saves do not send it.

The proposed protection is to make existing clients preserve objects they do not recognize, in a release before equation creation is enabled. Today, all three converters skip any paragraph child that is not a text span (the admin converter in `packages/admin/src/portable-text/convert.ts`, `packages/core/src/components/InlinePortableTextEditor.tsx`, and `packages/core/src/content/converters/portable-text-to-prosemirror.ts`), so an inline object is removed when content is loaded and the loss becomes permanent on the next save. The preservation release changes those converters to keep unrecognized paragraph children, including their keys, unchanged. Its write paths also remove `mathml` and `mathmlGenerator` from `mathInline` and `mathBlock` objects, so no server from this release onward stores MathML that it did not generate. It adds no authoring feature.

Equation creation is enabled only in a later release. Any client running the preservation release or newer then keeps equations it cannot edit. Shipping the format change before anything writes the new objects follows the expand-then-use pattern, and it also fixes the existing loss of any unrecognized inline object, not only equations.

Co-editing, which sites can turn on in the admin editor, loads and saves rich text through the same admin converter, so the preservation release also covers it. Equations in a shared document also depend on its existing rule that clients join a room only with a matching build, which keeps an editor without equation support from reading, and so deleting, equations in that room.

The same loss happens outside the editors, in current code. The CLI (`emdash content get`) and the API client (`EmDashClient`) return rich-text fields as Markdown by default, and MCP read tools do so when called with `markdown: true`. The conversion in `packages/core/src/client/portable-text.ts` skips every paragraph child that is not a text span, so `The result is \(x^n\).` becomes `The result is .`. Writing that Markdown back converts it to Portable Text and replaces the whole field, which deletes the equation without a warning. Display equations are not affected: unrecognized top-level blocks are written as `<!--ec:block {...} -->` comments and restored on write.

The preservation release also changes this conversion. Write each unrecognized paragraph child as an inline comment in the same form as the existing block comment, for example `<!--ec:inline {"_type":"mathInline","_key":"eq1","latex":"x^n"}-->`, and restore it on write. This keeps the object's type, key and fields, works for any inline object, and cannot be confused with literal `\(...\)` text. The block comment is recognized only on its own line, so the inline comment needs new parsing within paragraph text. As a further safeguard, reject a Markdown write that would remove inline objects present in the stored field. The comment omits `mathml` and `mathmlGenerator`, which keeps Markdown readable and small. A `mathml` or `mathmlGenerator` value written into a comment by hand has no effect, because the server removes both and regenerates them. The format is in [Appendix A.4](#a4-markdown-inline-comment).

Writing `\(...\)` itself in Markdown is not used for this conversion. The converter does not escape text, so existing literal `\(x\)` text would become an equation after a round trip, which contradicts the rule against converting existing delimiter text. Standard Markdown also reads `\(` as an escaped parenthesis. Accepting `\(...\)` on write as a shortcut for creating equations would need its own escaping rules.

Clients older than the preservation release can still drop equations, and revision history does not always keep a copy. Visual editor saves set `skipRevision: true`. Such a save replaces the previous draft revision when that revision is also an autosave and is not the live revision. If an equation was added in an autosaved draft of a published entry, a visual editor save that drops it removes the only stored copy. An equation in the published version survives in the live revision. Whether this remaining risk needs server-side protection is open ([question 1](#open-questions)). If it does, prefer a declaration that a client supports equations, which the server checks before accepting a save to content that contains them. Such a rejection must leave stored content intact and tell the author or API caller how to proceed.

Stored MathML reflects the Temml version that generated it, recorded in `mathmlGenerator`. Valid markup is not necessarily safe markup: if a Temml release fixes an escaping or security bug, MathML produced by the affected versions stays in stored content until it is regenerated. Each EmDash release therefore lists the generators whose output it accepts. A release that fixes such a bug removes the affected generators from that list, so their equations display escaped source, and runs a bounded maintenance task that regenerates MathML from `latex`. Upgrades without a security fix keep older generators on the list, and equations update when they are next saved. The first equation release accepts no earlier generator and runs the same task once over all existing equations, including draft revisions, because content stored before the preservation release may contain planted `mathml` with a forged `mathmlGenerator`. Until the task reaches an equation, it displays escaped source.

The task is maintenance, not an edit. It runs in bounded, resumable batches within the request limits of Node.js and Workers. It updates only `mathml` and `mathmlGenerator` in live content and in draft and scheduled revisions; older revisions keep their values, because the revision view converts `latex` in the browser and restoring a revision regenerates both fields. It does not change `version` or `updated_at`, so authors with an entry open get no save conflict. It creates no revision, runs no `content:afterSave` hooks or webhooks, and purges cached pages for the entries it changes.

Do not detect deletions by comparing equation keys before and after a save. No existing save path compares content this way, the frontend visual editor currently replaces every block key when it saves, and a missing key cannot show whether the author deleted the equation deliberately.

Upgrade testing must include older browser tabs, API clients, command-line tools, plugins, imports, and deployments running multiple application versions. Existing content without equations must retain its behavior.

Returning to an older release creates the same preservation risk. Disabling equation creation must leave existing equations readable and renderable; stored MathML lets public pages keep displaying them without Temml. A rollback plan must explain how operators retain that support or restore compatible software; removing an insertion button is insufficient. Do not automatically replace equation objects with plain text during rollback.

## Security and privacy

Equation source can arrive through an API or import as well as the editor, so it must be treated as untrusted input. Keep existing content permissions and protections against cross-site request forgery, where another site tries to submit changes using an author's session. Conversion requires no third-party service and does not send source outside the site.

Public pages output stored MathML as markup, so it must be safe. Only the server generates `mathml`, using Temml with the agreed security settings. From the preservation release onward, every write path described under [Convert and render stored equations](#convert-and-render-stored-equations) discards any supplied `mathml` and `mathmlGenerator`, including values in a site transfer package from another site, and the equation release regenerates them from `latex`. Temml supports commands that interact with HTML or external resources. Keep its `trust` option disabled to restrict those commands. Set its `throwOnError` option to `true`, so a failed conversion is detected and the equation is stored without MathML, instead of storing Temml's error output. Temml does not throw for an undefined command, such as a misspelled `\fracc`, even with `throwOnError` and `strict` enabled; it outputs the command name in its error color. Conversion and the editor preview must treat that output as a failure too, for example by setting a unique error color and checking the output for it. When no MathML is stored, escape HTML special characters such as `<` and `&` in the source before displaying it as text, so the browser cannot interpret the source as markup or scripts. Never treat source or exception messages as HTML. Save-time conversion alone does not make stored MathML trustworthy, because content can reach the database without it: equation objects written through the API by releases older than the preservation release, which the one-time regeneration replaces, writes by such releases after a rollback, and direct database edits. Public rendering therefore treats stored MathML as untrusted and passes it through a strict allowlist sanitizer before output. The sanitizer parses the markup rather than matching patterns. It reuses `sanitize-html`, which Core already uses on public pages through `sanitizeContent()` for HTML blocks and embeds, with a separate MathML allowlist. Both components are among the default Portable Text components, so the library is already in the code that public pages load, and sanitizing equations adds no parser, bundle size or startup cost. It keeps only a single `<math>` root, MathML elements and attributes that Temml's output for the agreed expression samples requires, and text. It removes everything else, including any non-MathML element, event-handler attribute, `href` and `src`. Temml 0.11.11 writes presentation as CSS in `style` attributes and as `class` names on common output, including every display equation, matrices, arrays, and the `cases` and `aligned` environments, as well as commands such as `\color` and `\boxed`. Removing them would change how common equations display, and the editor preview, which runs Temml without the sanitizer, would no longer match public pages. The sanitizer therefore keeps `style`, but rebuilds it from a list of allowed properties with strictly validated values, using the `allowedStyles` option of `sanitize-html`: colors as hexadecimal values or listed names, lengths with listed units, and listed border styles. It removes `url()`, `var()`, escapes, comments, and any property not on the list, including `position` and `transform`. It keeps only Temml's class names and validates color attributes such as `mathbackground` the same way. The property and class lists come from an audit of Temml's source and are reviewed, with the expression samples, on every Temml upgrade. Elements that could leave the MathML context, such as a closing `</math>` followed by HTML, are removed with their content. Sanitizing needs no secret and no database query, so it adds no query to logged-out requests on any installation. Its cost is CPU per equation, which a bounded in-memory cache per isolate, keyed by the stored string, can reduce. A signature computed with a server secret was considered instead. It was rejected because EmDash stores its secrets in the database unless an operator sets an environment variable, and anonymous page requests do not load a secret today. Checking a signature on those pages would add a database query on each cold start.

An expression can also consume excessive CPU or produce an extremely large layout. A **macro** is a command that expands into other notation; repeated expansion can make short input expensive to process. Bound macro expansion and rendered dimensions, and do not let definitions changed by one equation affect another. Also set source-length, nesting, rendering-work, and total-document limits: a macro limit alone does not bound all rendering cost. The numeric limits are set from measurements, as described under [Performance](#performance).

Apply these limits to saves from every supported client, to imports, and to editor previews. Log error categories and content locations rather than full authored source by default, so diagnostics do not unnecessarily expose private content.

## Performance

The visitor downloads no math JavaScript, and EmDash adds no math CSS or fonts by default. Displaying an equation requires no additional database query and runs no math library: its MathML is already in the fetched content. A site that adds Temml's stylesheet and a math font for more consistent typography adds those downloads. Sanitizing the stored MathML costs CPU per equation, reduced by an in-memory cache. The costs move to saving, to stored content size, and to editor previews.

Verify that preview code loaded on demand is not also bundled into the editor's initial download, and that Temml is not bundled into code that public pages load. Load Temml on the server only in the write paths that need it, so it does not add to the startup cost of public page requests.

Measure the actual EmDash production build rather than treating a library's published package size as the site's download cost. EmDash supports Node.js and Cloudflare Workers as server environments. In both, measure pages with zero, one, and many equations, plus oversized or deliberately expensive input. Record additional editor JavaScript, stored MathML size, Worker startup time, conversion CPU and latency on save, and sanitizing CPU per equation on public pages with and without the in-memory cache.

Converting at save time means a page with many equations costs no more CPU per visit than any other page of the same size. A save that contains many or expensive equations does the conversion work instead, so the input limits must keep a single save within the CPU limit of a Worker request. MathML is larger than its source, which increases stored content and page size; a per-field limit on the number of equations or total source size bounds both.

Numeric limits are set from measurements, not chosen in advance. Before equation creation is enabled, select a representative set of expressions and use it to set:

- per-equation limits on source length, nesting, macro expansion and rendered size;
- a per-field limit on the number of equations or total source size that keeps a save within the CPU limit of a Worker request and bounds stored and page size;
- a size budget that keeps a math-heavy entry within the D1 row size limit, given that MathML is larger than its source and is stored in the field and in every revision.

Enforce these limits in every write path and in editor previews.

## Failure handling

Failures should preserve the source and explain the action available to the author or site maintainer:

| Failure                                                                                                                | Required behavior                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Malformed or unsupported source, no stored MathML, or an unaccepted generator                                          | Store the source without MathML. Display escaped source for that equation and continue rendering the page. Let the author reopen it for correction. |
| Preview code or styles cannot load                                                                                     | Keep the source input and existing equation; offer retry or cancel.                                                                                 |
| Conversion fails or exceeds limits during a save                                                                       | Save the rest of the content and store the equation without MathML. Report which equation failed to the author or API caller.                       |
| Content save fails                                                                                                     | Retain the local edit and follow existing permission, conflict, and retry handling. Do not mark it as saved.                                        |
| A save is rejected because its client cannot preserve equations (only if a server-side compatibility check is adopted) | Keep server content unchanged. Retrying must not bypass the compatibility check.                                                                    |

Do not repeatedly retry malformed source: the same input will fail again. Asset loading may be retried explicitly. Error messages shown to public readers must not expose exception details or private content beyond the equation source already intended for that page.

## Verification

The implementation needs tests of complete author actions as well as converters. The following checks are required before equation creation is enabled:

| Area                     | Required checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stored source and keys   | All three converters preserve source through editing, saving, and reopening, and keep keys wherever that editor keeps block keys. Keys stay present and unique after copy, paste and duplication, including equations inside copied paragraphs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Authoring                | In both editors, test the insertion commands, including that Cancel leaves the document unchanged and that autosave while the input is open stores no equation, delimiter entry, reopening, Apply, Cancel, keyboard selection and deletion, copy/paste, undo/redo, focus changes, and save failure.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Delimiter recognition    | Verify inline and display pairs, unfinished and mismatched pairs, invalid source, unsupported placement, and the chosen paste and literal-marker rules. Confirm that prices, `$...$`, `$$...$$`, code, and existing saved delimiter text remain unchanged. Type expressions that existing input rules would rewrite, such as `\(x^2\)`, `\(f(c)\)`, `\(f'(x)\)`, `\(a * b * c\)`, `\("x"\)` and `\(a -- b\)`, including with IME input, and confirm the stored source matches what was typed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Existing editor features | Exercise every applicable row of the compatibility table. Test selections containing an equation alone, prose and equations together, or the whole document; also test a text cursor beside an equation. Check active formatting during insertion, shortcuts, paste, plugin changes, saved JSON, and visible styling.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Placement                | Test supported paragraphs, headings, lists, and quotes. Reject unsupported moves or insertions without changing the original content; preserve already stored unsupported tables.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Public rendering         | Production Astro builds for Node.js and Cloudflare output the stored MathML for the agreed expression samples in initial page HTML, without math-rendering JavaScript, CSS or fonts. Check how the samples display in current Chrome, Firefox and Safari.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Stored MathML            | Every storage path (content API from both editors, CLI and MCP; co-editing; seeds; plugin content writes; draft revisions; revision restore; site transfer import) regenerates `mathml` and `mathmlGenerator` from `latex` and discards supplied values, including values set by a `content:beforeSave` hook. On the preservation release, the same paths store an equation with planted `mathml` and a forged `mathmlGenerator` without either field. After the equation release is installed, the one-time regeneration replaces planted values in existing content and draft revisions, and restoring a revision written before it regenerates both fields. Conversion runs before the database transaction opens. Source that cannot be converted is stored without `mathml`. An equation object with planted `mathml`, such as `</math><img src=x onerror=…>`, written by a release older than the preservation release, outputs no element or attribute outside the allowlist after the upgrade, both on public pages and in draft previews. Test the sanitizer against known MathML and HTML parsing tricks. Editors and the revision view never insert stored `mathml`. Removing a generator from the accepted list makes its equations display source until regenerated. |
| Markdown round trip      | Read an entry with inline and display equations through the CLI, the API client, and MCP with `markdown: true`. Write the Markdown back unchanged and after editing nearby text, and confirm each equation's type, key and source survive. Confirm that existing literal `\(...\)` text stays text, and that a Markdown write removing an inline object is rejected.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Upgrades and rollback    | Older editor tabs, tools, imports, and mixed-version deployments cannot silently remove equations. Verify the documented procedure for disabling creation or returning to an earlier release.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Co-editing               | With co-editing turned on, equations survive a session with several editors and are saved unchanged. After an upgrade, a client rejoining a room from the previous build gets the stored equations back, and no equation is lost when the room drops its old state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Security and limits      | Test malformed source, unsafe commands and URLs, oversized layouts, repeated or nested macros, and large documents against the chosen limits.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Accessibility (TBD)      | Determine the accessibility approach and test requirements, including keyboard editing, screen readers, focus return, error announcements, translated controls, right-to-left text, and equations wider than a mobile screen.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Performance              | Verify no added public database queries, math JavaScript, CSS or fonts, and measure editor assets, stored size, startup, and save-time conversion against the chosen budgets.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Other content features   | Confirm that regenerating MathML without changing `latex` shows no change in revision comparison. Verify search, revision comparison, import/export, and site rendering overrides against their specified equation behavior.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

The expression samples, numeric budgets, and supported browser/screen-reader test combinations still need to be selected. This table states validation requirements, not completed results.

## Rollout and implementation

Implementation spans `packages/admin` for the admin editor and its conversions, and `packages/core` for shared types and conversion APIs, validation, the frontend visual editor, and Astro rendering. Shared code must let Core render equations without importing admin code into public pages.

1. Resolve whether older clients need server-side save protection, and numeric resource limits.
2. Release converter changes in both editors and in Core that preserve unrecognized paragraph children, including the shared admin converter (`packages/admin/src/portable-text/convert.ts`), before any release that can create equations. Include the Markdown conversion used by the CLI, the API client and MCP (`packages/core/src/client/portable-text.ts`). In the same release, make every write path, including revision restore, remove `mathml` and `mathmlGenerator` from equation objects.
3. Build a prototype that inserts and edits inline and display equations in both editors, preserves them through the converters, generates MathML on save, and outputs it on public pages.
4. Implement validation, and any agreed save protection, before enabling creation of equation objects. Add save-time conversion, the one-time regeneration of existing equations, the public components, editor controls, and the agreed search, revision, import, and export behavior.
5. Run the verification checks above. Specify compatible package versions and the upgrade and rollback procedure. Equation creation is enabled by default, without a setting: nothing changes until an author inserts an equation, and a setting can be added later without changing stored content.
6. Document supported notation, theme integration, limits, and recovery. Include changesets, the repository's release-note files, for affected published packages.

## Alternatives

The proposal separates the rendering library from the editor controls because neither alone solves storage and preservation in EmDash.

| Alternative                                      | Benefit                                                                                 | Trade-off for this feature                                                                                                                                                                                                         |
| ------------------------------------------------ | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Official TipTap Mathematics extension with KaTeX | Reuses equation commands and previews.                                                  | Still needs EmDash's converters and formatting rules, and uses KaTeX rather than Temml for previews. Prefer it over custom nodes only if it reduces maintenance while satisfying those requirements and matching save-time output. |
| KaTeX rendering on each request                  | Polished typography with KaTeX's fonts.                                                 | A large dependency that runs on every page request, and its HTML output needs KaTeX's CSS and fonts to be readable. Needs a cache to bound Worker CPU.                                                                             |
| Editor-generated MathML stored as sent           | Matches the WordPress Math block, which stores MathML from the editor.                  | MathML from a client is untrusted markup on public pages. The server regenerates it instead.                                                                                                                                       |
| GitHub-style ``$`...`$`` and ` ```math `         | Familiar from GitHub and GitLab Markdown; backticks keep the source apart from prose.   | In both editors, TipTap's inline code input rule turns `` `x` `` into code as soon as the second backtick is typed, before the closing `$`. Supporting it means changing that rule and making `$` a marker character again.        |
| Insertion commands only, without delimiters      | No accidental conversion; matches the WordPress Math block, which has no typed markers. | Slower for authors who write a lot of mathematics. The proposal keeps the commands and adds delimiters as a shortcut.                                                                                                              |
| MathLive                                         | Provides visual equation entry and a mathematical keyboard.                             | Adds another editing system beyond the proposed source input and preview.                                                                                                                                                          |
| MathJax server-side rendering                    | Offers broader rendering options, including SVG output.                                 | Adds setup and dependencies for capabilities this expression-only proposal does not currently require.                                                                                                                             |
| Markdown math plugins                            | Parse familiar math notation in Markdown.                                               | EmDash stores rich text as Portable Text; parsing Markdown does not make its editors preserve equation objects.                                                                                                                    |
| Independent EmDash plugin                        | Delivers math separately from Core.                                                     | Inline equation types and their conversion and preservation still require coordinated Core support.                                                                                                                                |

## Drawbacks

EmDash must maintain equation editing and conversion behavior. Temml supports only a subset of LaTeX mathematics, and source input assumes authors know enough notation to use it. Native MathML looks plainer than typeset mathematics unless a site adds a math font. Equations add stored markup, preview code, and conversion work on save. Stored MathML reflects the Temml version that generated it until the content is saved again. Search, revisions, and content-transfer tools need to understand the new objects. Once content contains equations, older software cannot safely edit it without a compatibility strategy.

## Open questions

The following decisions remain unresolved; the suggested behavior above does not settle them:

1. **Save compatibility:** After a preservation release ships, do clients older than that release need server-side save protection? If so, how do clients declare equation support, and which write paths check it? Which upgrade and rollback sequence is safe?

2. **Search and revisions:** How should search match source notation, and how should revision comparison present equation changes? Built-in search extracts text in SQL triggers that read only `text`, `alt`, `caption` and `code` keys, so indexing equation source needs a migration that re-indexes every search-enabled collection. Should that migration ship with the preservation release? Should the plain-text extraction used by Vectorize and AI Search include equation source too, and are snippets showing raw source acceptable?

3. **Delimiter interactions:** How should pasted delimiter text be handled? How can authors write literal marker pairs outside code, for example in a post about regular expressions that mentions `\(` and `\)` as plain text? Should sites be able to turn delimiter recognition off and rely on the insertion commands? How should Undo restore typed source without immediately converting it again? Should a display expression mixed with prose be rejected or split into a separate block?

4. **Accessibility (TBD):** The insertion commands let keyboard users add equations. How should they select, reopen, move and delete existing equations using only a keyboard? How should screen readers present equations and editing errors? Which translated controls, browser/screen-reader combinations, and right-to-left layouts need support and testing?

## Appendix A: Interfaces

Proposed names and signatures. Export paths are left to implementation.

### A.1 Stored objects

```ts
export interface PortableTextMathInline {
	_type: "mathInline";
	_key: string;
	latex: string;
	/** Generated by the server from `latex` on save; absent when conversion failed. */
	mathml?: string;
	/** Temml version and settings that produced `mathml`. */
	mathmlGenerator?: string;
	[field: string]: unknown;
}

export interface PortableTextMathBlock {
	_type: "mathBlock";
	_key: string;
	latex: string;
	mathml?: string;
	mathmlGenerator?: string;
	[field: string]: unknown;
}
```

### A.2 Paragraph child type and type guard

`PortableTextTextBlock.children` stays `PortableTextSpan[]` in 1.x. These are added alongside it:

```ts
export type PortableTextInlineChild =
	| PortableTextSpan
	| PortableTextMathInline
	| { _type: string; _key: string; [key: string]: unknown };

export function isPortableTextSpan(child: unknown): child is PortableTextSpan;
```

### A.3 Render helper

Returns an equation's stored MathML, passed through the MathML allowlist sanitizer, when its generator is accepted, or its escaped source otherwise, so an override cannot forget to sanitize or escape it. It runs no math library.

```ts
export type StoredMathResult = { ok: true; mathml: string } | { ok: false; escapedSource: string };

export function renderStoredMath(
	equation: PortableTextMathInline | PortableTextMathBlock,
): StoredMathResult;
```

Each write path calls an internal `prepareContentForStorage()` function, before any database transaction, which converts equations with the shared Temml settings, including the disabled `trust` option and the limits, and returns the equations that could not be converted. It is not part of the public API.

### A.4 Markdown inline comment

```text
<!--ec:inline JSON-->
```

`JSON` is the inline object serialized on one line, including `_type`, `_key` and its fields except `mathml` and `mathmlGenerator`, with `<` and `>` written as `\u003c` and `\u003e` so that source containing `-->` cannot end the comment early. The comment appears inside paragraph text where the object was. `markdownToPortableText` restores it; malformed JSON stays literal text.

### A.5 Input-rule guard

```ts
/** True when textBefore contains \( or \[ without a matching close after it. */
export function hasOpenMathDelimiter(textBefore: string): boolean;

/** Returns a rule whose find matches nothing while a delimiter is open. */
export function guardMathDelimiters(rule: InputRule): InputRule;
```

### A.6 Editor nodes

| Node         | Kind                       | Attributes                                                               | Portable Text type       |
| ------------ | -------------------------- | ------------------------------------------------------------------------ | ------------------------ |
| `mathInline` | Inline atom                | `latex: string`, `key: string \| null`, `extra: Record<string, unknown>` | `PortableTextMathInline` |
| `mathBlock`  | Block atom, top level only | `latex: string`, `key: string \| null`, `extra: Record<string, unknown>` | `PortableTextMathBlock`  |

`extra` holds any stored fields the editor does not recognize. Converters copy them back unchanged on save, so the node never edits or drops them.

Each node's plain-text form is `\(latex\)` or `\[latex\]`, used for the clipboard.
