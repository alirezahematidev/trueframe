import { DEVICE_PARTS, type Device, type DesignNode, type IgnoredArea, type Rect } from '@pixelforge/shared-types';
import type { MappedNode } from './mapping.ts';

const scaled = (r: Rect, k: number): Rect => ({ x: r.x * k, y: r.y * k, width: r.width * k, height: r.height * k });
const grown = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, width: r.width + by * 2, height: r.height + by * 2 });
type Radii = [number, number, number, number];

/** How thick the outline of a device is that somebody drew over the screen, or null if only its picture knows. */
function outlineOf(n: DesignNode): number | null {
  if (n.childIds.length || n.style.fills.some((f) => f.visible) || !n.style.strokes.some((s) => s.visible) || !n.style.strokeWeights) return null;
  return n.style.strokeAlign === 'outside' ? 0 : Math.max(...n.style.strokeWeights) / (n.style.strokeAlign === 'center' ? 2 : 1);
}

/** Where the design's picture shows the device and not the page. */
export function deviceAreas(device: Device, all: MappedNode[], scale: number): IgnoredArea[] {
  const of = new Map(all.map((n) => [n.node.id, n]));
  const out: IgnoredArea[] = device.parts.flatMap((p) => p.nodeIds.flatMap((id): IgnoredArea[] => {
    const n = of.get(id);
    if (!n) return [];
    const b = n.region.bounds;
    if (p.kind !== 'device-frame') return [{ within: [{ rect: scaled(b, scale) }] }];
    const thick = outlineOf(n.node);
    return thick === null ? [] : [{ within: [{ rect: scaled(b, scale) }], except: [{ rect: scaled(grown(b, -thick), scale), radii: (n.node.style.cornerRadii ?? [0, 0, 0, 0]).map((r) => Math.max(0, r - thick) * scale) as Radii }] }];
  }));
  const frame = of.get(device.screenId);
  if (device.corners && frame) {
    const b = scaled(frame.region.bounds, scale);
    // A little rounder than drawn, because Figma smooths corners and the edge is a mix of both sides.
    out.push({ within: [{ rect: b }], except: [{ rect: grown(b, 1), radii: device.corners.map((r) => r * scale + 3) as Radii }] });
  }
  return out;
}

const list = (all: string[]) => (all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : all[0]!);
/** What was not judged because of that, in words. */
export function deviceNotes(device: Device, all: MappedNode[], width: number): string[] {
  const of = new Map(all.map((n) => [n.node.id, n.node]));
  const out: string[] = [];
  const known = device.parts.filter((p) => p.kind !== 'device-frame' || p.nodeIds.every((id) => outlineOf(of.get(id)!) !== null));
  const names = [...new Set(known.map((p) => `the ${DEVICE_PARTS[p.kind]}`))];
  const who = known.every((p) => p.kind === 'browser-bar') ? 'the browser' : width <= 480 ? 'the phone' : 'the device';
  const room = (['top', 'bottom'] as const).flatMap((e) => (device[e] ? [`${Math.round(device[e])}px at the ${e}`] : []));
  if (names.length) out.push(`${list(names).replace(/^t/, 'T')} in the design ${names.length === 1 ? 'is' : 'are'} drawn by ${who}, not by the page, so ${names.length === 1 ? 'that area was' : 'those areas were'} not judged.${room.length ? ` The page was told to keep ${list(room)} clear.` : ''}`);
  if (known.length < device.parts.length) out.push("A picture of the device lies over the design. Which pixels it covers is not known, so what it hides at the edges counts as different.");
  if (device.corners) out.push(`The frame's corners are rounded by ${Math.round(device.corners[0])}px like the glass of a phone. What lies outside of them was not judged, and the page needs no such corners.`);
  return out;
}
