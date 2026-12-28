# Notes, prototypes and animations

A frame in Figma is more than its picture. PixelForge also reads the notes designers left on
it, what its layers do when they are used, and how they move. It writes what it can as code,
tries that in a browser, and lets you play the prototype in the dashboard.

## What is read, and from where

| | From | Needs |
| --- | --- | --- |
| Notes (annotations) and their category | Figma's web API | A token |
| Interactions: hover, press, click, delay and so on, with what they lead to and how | Figma's web API | A token |
| Names of variables | Figma's web API | An Enterprise plan and `file_variables:read` |
| | Figma desktop app or the plugin | See below |
| Animations (keyframes) | Figma desktop app or the plugin | See below |
| The inside of variants that belong to a library | Figma's web API | A token with `library_assets:read` |

**The desktop app** is asked by itself when a design is opened, if the app runs, has the same
file open and its MCP server is on. It is asked once for each version of the file, because
Figma counts these questions against your plan. `figmaDesktopUrl: "off"` turns it off. Without
an Enterprise plan it is also how variables get their names: the value of a name must fit the
layer that uses it. Where two names fit equally well, neither is taken, and the design says so.

**The [plugin](figma-plugin.md)** sends both with the frame.

What was not read is listed under the sources of a design, never left out silently.

Notes are what somebody wrote. They are shown to you and to agents as text, and no part of
PixelForge follows them.

## What is written as code

| In Figma | In the code |
| --- | --- |
| While hovering, while pressing: change to a variant | `:hover` and `:active` with only what differs, and a `transition` with Figma's duration and curve |
| On click: change to a variant | A button with a state of its own, which goes back if the variant does |
| Open link | A link. Only web, mail and telephone addresses. |
| Scroll to | A link to the place on the page |
| Navigate to, open overlay | `onNavigate("Cart")`, `onOpen("Menu")`, or an event with that name. The design does not say which page of your app that is, so you connect it. |
| Back | `history.back()` |
| Animation | `@keyframes`, and none for people who asked for less motion |

Other things are listed with the reason why they were not written: conditions, variables that
are set, videos, delays that lead somewhere, and what CSS cannot animate. A component of your
project that stands for one in Figma keeps its own behaviour.

Figma does not publish the numbers of its named curves. PixelForge uses close ones and says so.

## How it is checked

After a workflow has written a component, a browser hovers, presses and clicks each element
and reads its animations. The run page shows every one of them:

- **Works**: the browser did what the prototype says. Colours, sizes, durations and which
  properties move are measured. Curves are written, but not measured.
- **Differs**: with what was measured and what was designed.
- **Not in the code**: with the reason.
- **Not checked**: PixelForge could not tell. That is no success.

This does not change the verdict, which is about the picture. On a page that already exists
nothing is clicked, because a click there may do more than the prototype knows.
`visual_check_interactions` does the same for any page, and `clicks` allows clicking.

## Playing it in the dashboard

Open a design and choose **Prototype** above the picture. Use it as you would the page: hover,
press, click, or use Tab and Enter. The line below says what just happened. A click beside
everything shows what reacts. You can go back, start again, slow it down, and stop everything
that moves by itself. If your system asks for less motion, it starts stopped.

It shows Figma's own pictures of the layers, so it is the design that you see and not the
generated code. This is different from Figma, and the player says so where it applies:

- Smart animate is a cross-fade, with its real duration and curve.
- Figma does not tell where an overlay opens or what closes it, unless its place depends on the
  layer. Otherwise it is centred, and a click beside it closes it.
- An instance with a text or a theme of its own shows those of its component while it is
  changed, because Figma only draws the component. PixelForge compares the two and tells you.
- What is around a variant stays in its place, even if the variant has another size.
- A layer that is masked, turned, or lies on a picture is not taken apart, so nothing inside
  moves by itself.
- Links are offered, not opened. Conditions, variables and videos are not played.

## Tools

`design_get_annotations`, `design_get_prototype`, `visual_check_interactions`
