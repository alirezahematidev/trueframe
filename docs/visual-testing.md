# How a comparison is judged

`visual_compare_frame` renders the Figma frame and the page at the same size, then
answers two separate questions: how different are the images, and which property of which
node is wrong.

## Images

Images are never resized or shifted. If their sizes differ, the area only one of them
covers counts as different.

| Metric | Definition |
| --- | --- |
| Different pixels | Any channel differs at all. |
| Visible difference | Percent of pixels with CIEDE2000 above 2.3, the usual just-noticeable difference. |
| Mean absolute error | 0 to 255, over pixels and channels. |
| SSIM | Gaussian window of 11, sigma 1.5, on Rec. 709 luma. |
| MS-SSIM | Five scales, Wang et al. weights. `null` below 176px. |
| Edge similarity | F1 of Sobel edges, matched within 1px. |

The development badge of Next.js is hidden, and so is its error dialog, because any failed request of the app opens one. The report quotes the error, so it is not lost.

`alignment` looks for one global shift and for device-pixel-ratio mistakes. It is a
diagnosis. No metric is corrected by it.

## Nodes

Each node is paired with an element: by `data-trueframe-node` (confidence 1), else by
its text (0.8 to 0.95), else by position (at most 0.75). Boxes, fonts and styles are then
compared with the browser's computed values. Position tolerance is 1px, or 2px for text.

- When a container has moved, its contents are not reported again.
- `visiblePercent` says how much of the node's area visibly differs. A wrong value that
  changes no pixel is ranked `low`.
- Differences that no checked property explains are reported as `unexplained`.
- Fonts are checked as drawn, not only as requested, in Chromium.

Colours written as `oklch()`, `lab()`, `color()` and the like are compared as the sRGB colour
the browser draws.

## What only shows the device

Designs of phone screens are often drawn to look real: a phone stands around the screen, and
the screen has a status bar with a clock and a battery. None of that belongs to the page. The
phone draws it, or nobody does. Trueframe recognises these parts, does not build them, and
does not judge a page by them:

| Part | Recognised by its name, or by |
| --- | --- |
| Status bar | A clock beside signs for the network and the battery, or beside other small icons, at the top |
| Home indicator | A short thin line in the middle of the lower edge |
| Navigation buttons | Android's three signs at the bottom |
| Camera cut-out | An empty black pill in the middle of the upper edge |
| Keyboard | Keys with letters together with space, return and the like |
| Browser's bar | The three buttons of a window beside an address |
| Phone around the screen | A screen with a status bar of its own inside a larger frame. Only the screen is built then |

Figma does not say what a layer is for, so this is inferred. Every part therefore comes with
what it was recognised by and a confidence. You see both in the dashboard on the page of the
design, in the plan of a workflow, and from the tool `design_get_device_parts`. A name alone is
not enough where the contents say otherwise: an "Order status bar" with other words in it stays
in the page.

The page keeps clear of the bars with `env(safe-area-inset-top)` and
`env(safe-area-inset-bottom)`. On a phone they have the height of its own bars, everywhere else
they are 0, so there is no gap. For a comparison the page is told the heights of the design.
The report names the areas that were not judged and says how much room was kept.

Two limits:

- A page that was not made by Trueframe and does not use these values starts at the top, and
  is then compared as it is: too high by the height of the bar.
- If a frame holds several devices, there is no single screen to build. All of it is built, and
  the plan says which screens you can open instead.

If your app draws such parts itself, set `deviceParts` to `build`
(see [configuration](configuration.md)).

## A component with real data

`visual_compare_frame` needs a page that shows what the design shows. A running app does not: a
product card shows another product. `visual_check_component` is made for that. It takes a link and
the address of a page, finds on the page what the link shows, and compares what does not depend
on the data:

| Compared | Not compared |
| --- | --- |
| Font, size, weight, colour, letter spacing, struck through; line height where text wraps | The words, unless `texts` is `exact` |
| Background, border, corners, and whether there is a shadow | Gradients beyond there being one, blur |
| Size of icons and badges, proportions of pictures | What pictures and icons show |
| Space between neighbours, and to the edges | Width and height of the whole, which are only told |
| What only one of both has, and how often things repeat | Other states, and what happens on hover or press |

- **Where it is on the page.** Nobody has to say. Elements of about the size of the design are
  compared with it, and the one that shows most of it is taken: the card itself, not the cell or
  the link around it. The answer names the element and has its picture, so that you can see that
  it is the right one. If it is not, `component` (its name in the code) or `selector` says which.
  What is compared is often what is not finished: a card that lacks a third of its design is
  still found, and what it lacks is listed as only in the design.
- **Which state.** A link to a sheet or to a set of variants shows several states. Each element
  is given to the state it shows most of, and each state is compared with the best of its
  elements. A page seldom shows all of them: those that were not compared are listed in `leftOut`,
  each with the reason, and no other element is compared in their place. `nodeId` names one state,
  and `about` chooses by words ("the card that is sold out"), among what the design itself calls
  its states.
- **Pieces of a component.** A sheet often explains the pieces of its component one by one: the
  price, the badges, the heart. By itself, a price looks like many rows of text on a page. So a
  piece is only looked for inside of the component, where that was found, and at the place where
  the component has it. It is compared by itself when one element of the page holds just that
  piece. Otherwise it stays a part of the comparison of the component, and `leftOut` says so.
- **Two examples that show the same.** Where nothing that is compared tells one state from another
  in the design, such as a switch that changes nothing in the drawing, the second one is not
  compared again, and that is said too.
- **Which one of several.** With one state, `nth` chooses another of the elements that show it.
- **Which part is which.** Parts are paired by the same words, else by place and look. A pair that
  was found by its place can be wrong, so every difference has a confidence, all pairs are listed,
  and `parts` corrects one.
- **The answer** is `differs`, `look` or `matches`. `look` means that there is no certain difference,
  but something to see for yourself, such as a part that only one side has. How many checks passed
  is given beside it. `matches` speaks for what was compared, not for what was not.

Naming a component needs the development server of a React, Vue or Svelte app. A selector works
everywhere, and so does finding it by what it is made of.

What finding it that way cannot do: tell two components apart that are built alike, such as a
product card and an advertisement made of a picture, a line of text and a price. And a state
that only differs in what is not compared, such as the words, is not told from its neighbour.
A piece of two or three parts can be paired with something else that stands in its place.
The pictures in the answer are there for that.

### From the dashboard

**Workflows → New workflow → Check a page that exists** does the same without a prompt. Give the
Figma link and the address of a running page, and say in your own words what you mean, such as
"the gallery on mobile".

Where Claude Code is installed, **Let Claude Code compare** is on. Trueframe then starts it in
the background, with your own account. It reads the design and the notes around it, decides what
the page is opened as, and compares each state. It looks at both pictures of each, and checks
again where the wrong element was taken. It can read your code but changes no file and runs no
command, and you can watch or stop it. **Compare again** repeats it after a change. If the model
in your Claude settings is not available, the default model of your account is used and the page
says so.

With the switch off, or without Claude Code, a fixed search finds the element. That takes seconds
and uses no account, but it can take the wrong one. **Check again** repeats it.

Both show each state of the design beside the element that was taken for it, what differs between
the two, and which states were not compared. The bin beside a comparison deletes it with its
pictures, here and under **Comparisons**. The code and the rest of the workflow stay.

Without Claude Code, what the link leads to decides what happens:

| The link shows | What is compared |
| --- | --- |
| A sheet that explains a component, or its variants | Each state with the element on the page that shows it |
| One component, or a part of a screen | The same, with one state. If the page shows nothing else, such as the preview of a generated component, the two are compared as a whole |
| A screen | The whole page, pixel by pixel and element by element, as `visual_compare_frame` does |

Only a comparison as a whole corrects code, and only where writing is allowed. The others
list what differs.

### Phones

Many apps send a phone another page than a small window. So a design that is as large as a
phone's screen is compared with the page opened as a phone: with its user agent, touch, and the
page's own viewport settings. The result says so, and `device: "desktop"` turns it off. Firefox can
only be told the user agent and touch.

## Web components

A custom element decides itself which of its layers carries a colour or a padding, so the
styles of its boxes are not compared one by one. Its place, its size and its text are, and
the pixels of what it draws count like all others. The report names these elements.

## Pictures

A design often holds placeholders where the page shows real pictures. What a picture shows
should not decide a comparison, so by default (`images: "placeholder"`) both sides are painted
over with the same gray (`#C3C7CE`) before they are compared:

- What a picture shows does not count, whether it is the design's or another. Its place, size,
  corners and proportions still do, and so does everything opaque that lies on it, such as a
  badge. What is see-through there, such as a text or an icon right on a photo, is covered with
  it. Its styles are still compared.
- Icons and other vector art are no pictures in this sense. They are compared as they are.
- A picture that is missing, did not load or is stretched is a mistake, and stays visible.

This holds for whole frames and for single components. The report names the pictures, says how
much of the frame they are, and gives the metrics with nothing left out. MS-SSIM cannot leave
parts out, so it is `null` then. Both screenshots are also kept as they were: **Show what was
covered** brings them back in the dashboard. Set `images` to `exact`, for all comparisons or
for one, if the page must show the design's own pictures.

## Verdict

There is no combined score. Every criterion must hold:

| Criterion | Default |
| --- | --- |
| `maxVisibleDifferencePercent` | 1 |
| `minSsim` | 0.98 |
| `minEdgeSimilarity` | 0.95 |
| `minGeometryAccuracy`, `minTypographyAccuracy` | 0.98 of checks |
| `minAssetAccuracy` | 1 |
| `maxHighSeverityFindings` | 0 |
| `maxConfirmedFindings` | 0. Confidence of at least 0.7, and visible. |

`inconclusive` means nothing failed, but something could not be measured.

## Known limits

- Figma and browsers rasterise text differently. A correct page is not expected to reach
  0 different pixels against a real Figma export. The defaults were tried on one real
  design, where a page with only a font missing differed visibly in 0.7% of its pixels.
- When a text mixes styles, its whole text is compared, but only its base style.
- For shadows only the number is compared; gradients and image crops are judged by pixels.
- Rotated nodes are compared by their bounding box.
- Closed shadow roots, iframes and pseudo-elements are not inspected.
