# Mirro design guide

What the interface looks like and why. The values live in two files: the CSS variables at the top of `apps/web/src/styles.css`, and the canvas colours in `packages/shared/src/palette.js`.

## The idea

People come to Mirro to look at a board, so while a board is open it is the only colourful thing on the screen. Everything around it is white, warm grey and near-black, with one blue for the thing you are most likely to do next.

![A retro board with two other people on it](docs/screens/board.png)

## Colour

| Token | Value | Used for | Why |
|---|---|---|---|
| `--ink` | `#15171c` | Text, icons | Softer than pure black, still 11:1 or better on every sticky note colour |
| `--muted` | `#5c616c` | Secondary text | 6.2:1 on white and 5.6:1 on the canvas, so it is quiet but readable |
| `--ground` | `#f4f4f1` | Canvas, sidebar | A warm grey, so white shapes and frames stand out without a heavy border |
| `--sky` | `#e6edfc` | Behind the boards and account pages | The plain part of the background picture. Secondary text on it is still 5.3:1 |
| `--accent` | `#2447f0` | Main button, selected tool, selection box, focus ring | At least 4:1 against every note colour, so a selection is always visible |
| `--danger`, `--good`, `--warn` | red, green, amber | Errors, badges and job status | Only for status, and always next to a word, so colour is never the only signal |
| Yellow `#ffc531` | | Logo and workspace initial | The sticky-note colour, used as the brand's second colour |

**Sticky notes** use eight light colours of similar strength, so no colour looks more important than another. Frames use paler versions of the same colours, which keeps the notes in front. The AI facilitator picks from the same palette, so its output matches notes people make.

**People** get a dark colour for their avatar, cursor and selection. All ten carry white text at 4.5:1 or better, and none is close to the selection blue, so you can tell your own selection from someone else's.

**Text** can be black, grey, red, brown, green, blue, purple or white. All but white read at 4.7:1 or better on every note colour, so recolouring a note never makes its text hard to read. White is there for shapes with a dark fill, such as the stages in the user journey template.

## Type

One family, [Geist](https://github.com/vercel/geist-font) (open source, SIL OFL), for the interface and the canvas.

It is bundled with the app instead of relying on system fonts. A Mac and a Windows laptop have different system fonts with different letter widths, so the same sticky note would wrap at different words for two people on one board. Shipping the font means everyone sees the same lines.

| Size | Used for |
|---|---|
| 26 to 32 px | Page titles |
| 18 px | Dialog titles and sections |
| 14 px | Everything you read or click |
| 13 px | Times and other details |

Numbers that change in place, such as the zoom level, use equal-width digits so the controls don't shift.

## Spacing and shape

- Gaps are mostly 8, 12, 16 or 24 px. Related things sit closer together than unrelated ones, which does most of the grouping without boxes.
- Corners: 8 px on controls, 12 to 14 px on panels and dialogs, 3 px on sticky notes because paper has nearly square corners.
- A shadow means "this floats above what is behind it" (toolbar, zoom, menus, dialogs, and cards on the background picture). Things that are fixed in place get a thin line instead.

## Buttons

- **Blue** is the main action. There is one per screen or dialog, plus Share and Draw diagram on a board.
- **White with a border** is every other action.
- **Blue text** is a small action inside a row, such as Reply or Undo.
- A label says what happens: "Create board" and "Save version", not "OK".
- Icons come from one set ([Lucide](https://lucide.dev)). Each icon-only button has a tooltip and a name for screen readers, and drawing tools show their keyboard shortcut.

## Decisions worth explaining

- **The toolbar floats and the side panel closes**, so the board can use nearly the whole window.
- **You comment on the thing itself.** Press the comment button or M, click, and the box opens at that spot, so nobody has to select first and then look for a text box in a side panel. What you point at gets an outline, and a line at the top of the box says what the comment is about. Enter posts, Shift+Enter starts a new line.

  ![Writing a comment next to the note it is about](docs/screens/comment.png)

- **A pin marks each conversation**, with the picture of who started it and the number of messages. Its lower left tip is the exact spot. On an object, that spot is kept as a share of its size, so the pin stays on the same part when the object is moved or resized. Pins keep their size while you zoom, and shrink to half on a board seen from afar. Pins are HTML buttons over the canvas, so they work with the keyboard and screen readers.
- **Unsent comments are kept.** A click elsewhere closes an empty box, but not one with text in it. After Escape or the close button, the text is back the next time you open a box there.
- **The Comments panel is the list of everything**, including comments about the whole board, on deleted objects and, if you want, resolved ones. A click on what a comment is about goes to its pin.
- **Text styles float next to the text; fill colour, order and delete stay at the top.** The text bar sits above what you selected, moves below it near the top of the screen, and hides while you drag. Its menus open away from the text, so you see the change as you make it. Clicking in it doesn't end your typing.
- **A text style covers the whole note, shape or text box**, not single words. That suits short notes, and keeps the text a plain string for the AI and the API. Notes and shapes still shrink their text when it doesn't fit, and the size menu then says which size is shown. Text boxes grow instead.
- **Board cards show the real board.** The preview uses the same drawing code as the canvas and only loads when the card scrolls into view.
- **The boards and account pages have a background picture; the board doesn't.** The picture is sticky notes in paler versions of the board's colours, kept to the bottom edge. Text you need to read sits on white cards or on the plain blue above the notes. It is one 4 KB SVG (`apps/web/src/assets/background.svg`), so it stays sharp on any screen. Behind a real board it would get mixed up with people's own notes.
- **A share link is written as a sentence**, not as a row of settings: "Can view until Wed, 30 Dec, 11:40 am. Maya Rao joined, and loses access when it ends." It answers what the link allows, until when, who used it and what happens to them, in the order people ask. The address itself says nothing useful, so there is only a button to copy it.
- **Guests get the same facts at each step.** Before signing in they see who invited them, to which board and on which terms. On the board, the same terms are behind the role label at the top, which shows the time left and turns amber in the last hour. After the end, the page says what happened and who to ask. A dead link says so at once, before anyone makes an account for nothing.
- **Changing when a link ends opens a small dialog** instead of a dropdown in the row, because a dropdown applies its value at once, and one press of an arrow key could cut people off.

  ![The share dialog before and after](docs/screens/share-owner.png)

  ![What a guest sees at each step, before and after](docs/screens/share-guest.png)

- **Dialogs are the browser's own `<dialog>` element**, restyled. The browser handles focus, Escape and the background, and canvas shortcuts are off while one is open, so pressing Delete in a text box can't delete part of the board.
- **Voice works wherever you write, and always the same way.** Every text box has a microphone in its bottom right corner: comments, the AI prompt, and names in dialogs. On the board, an open text box has a Speak button under it. All of them turn red while listening, and all of them stop with the same button, `Alt M` (`⌥ M` on a Mac) or Escape. Only one listens at a time.
- **The toolbar's microphone goes by what you are doing.** It speaks into the text you are editing, or the object you have selected. With nothing selected, each sentence becomes a new sticky note, text, rectangle or ellipse, placed where nothing is covered.
- **Spoken words appear where they will end up**, while you are still talking, and one sentence is one undo step. Voice does what typing would do, so selected text is replaced. Email addresses and passwords have no microphone, because speech gets them wrong and a password shouldn't be said out loud.
- **A board opens fitted to the screen** the first time, and where you left it after that.
- **Note shadows are three faint rectangles**, not a real blur, because a blur is slow when 2,000 notes are on screen. Below 22% zoom, notes drop the shadow and show text as grey bars.
- **Light theme only for now.** Note colours carry meaning on a board, and a dark theme would need its own tested set.

## Adding something new

1. Use the variables in `styles.css`. A new hex value in a component is a sign that something is off.
2. Reuse the pieces in `apps/web/src/ui/kit.jsx` (avatar, menu, role select) and `overlays.jsx` (dialogs, toasts). A new text box gets a `MicButton` from `Mic.jsx`.
3. Check it with the keyboard only, and at 390 px wide.
