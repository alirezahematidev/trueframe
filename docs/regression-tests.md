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

`start` is a script in `package.json`. It is stopped afterwards, or left alone if the
site was already running. Give `url` instead if something else serves the site. A plain
HTML project needs neither. Every setting is described in
[tests.schema.json](../schemas/tests.schema.json).

```sh
pixelforge test                  # the first time, every page is "new"
pixelforge test --approve        # after looking at pixelforge/results/index.html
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

Fonts and edges are drawn differently by each system and browser version. So each has its
own baseline, named for example `chromium-161-linux-x64-1280x800@1-light.png`, and one is
never compared with another. After a browser update the pages are "new" again; delete the
old files when you approve the new ones.

## In CI

The command exits with 0 if nothing changed, 1 if something changed or has no baseline,
and 2 if the tests could not run. In GitHub Actions, once PixelForge and Chromium are
installed:

```yaml
- run: pixelforge test
- uses: actions/upload-artifact@v4
  if: failure()
  with:
    name: visual-tests
    path: pixelforge/results
```

If CI runs on another system than yours, its pages are "new" the first time. Download the
uploaded folder, put it in place of your `pixelforge/results`, look at `index.html`, and
run `pixelforge test --approve`. That adds the baselines for CI's system.

PixelForge is not published to npm. Build its package on the same kind of system with
`pnpm run package`, or take it from the artifacts of PixelForge's own CI run.
