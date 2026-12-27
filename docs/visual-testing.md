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

The development badge of Next.js is hidden, and the report says so. Its error dialog is not.

`alignment` looks for one global shift and for device-pixel-ratio mistakes. It is a
diagnosis. No metric is corrected by it.

## Nodes

Each node is paired with an element: by `data-pixelforge-node` (confidence 1), else by
its text (0.8 to 0.95), else by position (at most 0.75). Boxes, fonts and styles are then
compared with the browser's computed values. Position tolerance is 1px, or 2px for text.

- When a container has moved, its contents are not reported again.
- `visiblePercent` says how much of the node's area visibly differs. A wrong value that
  changes no pixel is ranked `low`.
- Differences that no checked property explains are reported as `unexplained`.
- Fonts are checked as drawn, not only as requested, in Chromium.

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
