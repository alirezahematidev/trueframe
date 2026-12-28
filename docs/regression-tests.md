# Visual regression tests

`pixelforge test` compares pages of a project with approved pictures of them, the
baselines. It needs neither Figma nor an account, so it suits CI.

## Set up

Create `pixelforge/tests.json` in the project:

```json
{
  "start": "dev",
  "sizes": ["1280x800", "390x844"],
  "pages": [
    { "name": "home", "path": "/" },
    { "name": "price-table", "path": "/pricing", "rootSelector": "#prices" }
  ]
}
```

A page with `"device": "phone"` is opened as a phone does, for apps that decide by that and not by
the width of the window. Such pictures are kept apart from the others.

`start` is a script in `package.json`. It is stopped afterwards, or left alone if the
site was already running. Give `url` instead if something else serves the site. A plain
HTML project needs neither. Every setting is described in
[tests.schema.json](../schemas/tests.schema.json).

```sh
npx pixelforge test              # the first time, every page is "new"
npx pixelforge test --approve    # after looking at pixelforge/results/index.html
git add pixelforge
```

## Approving

A run never changes a baseline. `--approve` takes the pictures of the last run, so what
is approved is what you looked at, even if the page has changed since. Add
`--only home` to approve some pages only. It is refused when `CI` is set: approve on your
machine and commit, and the change to the picture is reviewed with the code.

## What counts as changed

By default a page fails if any pixel visibly differs (CIEDE2000 above 2.3).
`maxVisibleDifferencePercent` allows more, for all pages or for one. Time stands still
and animations are finished while a page is captured, but content that differs on each
visit, such as random or live data, has to be kept out of the test.

`mask` does that, for all pages or for one. What its CSS selectors match is covered with a
flat colour, so its place and size are still compared but not what it shows:

```json
{ "name": "shop", "path": "/shop", "mask": [".product img", "[data-live]"] }
```

The report says so if a selector matches nothing.

Fonts and edges are drawn differently by each system and browser version. So each has its
own baseline, named for example `chromium-161-linux-x64-1280x800@1-light.png`, and one is
never compared with another. After a browser update the pages are "new" again; delete the
old files when you approve the new ones.

## In CI

The command exits with 0 if nothing changed, 1 if something changed or has no baseline,
and 2 if the tests could not run. In GitHub Actions, after `npm ci` and
`npx playwright install --with-deps --only-shell chromium`:

```yaml
- run: npx pixelforge test
- uses: actions/upload-artifact@v4
  if: failure()
  with:
    name: visual-tests
    path: pixelforge/results
```

If CI runs on another system than yours, its pages are "new" the first time. Download the
uploaded folder, put it in place of your `pixelforge/results`, look at `index.html`, and
run `npx pixelforge test --approve`. That adds the baselines for CI's system.
