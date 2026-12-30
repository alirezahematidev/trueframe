/** Shapes produced by the Rust core. Field meanings are documented in `crates/`. */

export { DEVICE_PARTS, describeParts, findDevice, noDevice, type Device, type DevicePart, type DevicePartKind, type LeftOut } from './device.ts';

export interface Rect { x: number; y: number; width: number; height: number }

export interface Row {
  id: string; type: string; name: string; depth: number; bounds: Rect | null; children: number;
  text?: string; component?: string; hidden?: boolean; warnings?: number;
  /** Notes of a designer on it, what it reacts to, and whether it has keyframes. */
  notes?: number; interactions?: number; animated?: boolean;
}
export interface Page<T> { items: T[]; total: number; nextOffset: number | null }

export interface Warning { code: string; property: string | null; message: string }
export interface Inference { property: string; value: unknown; rule: string; confidence: number }

export interface Paint {
  kind: string; visible: boolean; opacity: number; blendMode: string | null; hex?: string;
  gradient?: { handles: { x: number; y: number }[]; stops: { position: number; hex: string }[] };
  image?: { imageRef: string | null; scaleMode: string | null };
}
export interface TextStyle {
  fontFamily: string | null; fontPostScriptName: string | null; fontStyle: string | null; italic: boolean;
  fontWeight: number | null; fontSize: number | null; lineHeightPx: number | null; lineHeightUnit: string | null;
  letterSpacing: number; textCase: string | null; decoration: string | null; hex: string | null;
}
export interface DesignNode {
  id: string; nodeType: string; name: string; parentId: string | null; childIds: string[]; depth: number;
  zIndex: number; visible: boolean; effectiveVisible: boolean;
  geometry: {
    absoluteBounds: Rect | null; renderBounds: Rect | null; parentRelative: Rect | null;
    size: { x: number; y: number } | null; rotation: number | null; absoluteRotation: number | null; clipsContent: boolean;
  } & Record<string, unknown>;
  layout: {
    mode: 'none' | 'horizontal' | 'vertical' | 'grid'; wrap: boolean; itemSpacing: number; padding: [number, number, number, number];
    mainAxisAlign: string | null; crossAxisAlign: string | null; sizingHorizontal: string | null; sizingVertical: string | null;
    absoluteInAutoLayout: boolean;
  } & Record<string, unknown>;
  style: {
    opacity: number; effectiveOpacity: number; blendMode: string | null; fills: Paint[]; strokes: Paint[];
    strokeWeights: [number, number, number, number] | null; strokeAlign: string | null;
    cornerRadii: [number, number, number, number] | null;
    effects: { kind: string; visible: boolean; radius: number | null; hex: string | null; offset: { x: number; y: number } | null; spread: number | null }[];
    maskedBy: string | null; sharedStyles: { slot: string; id: string; name: string | null }[];
  } & Record<string, unknown>;
  typography?: {
    characters: string; base: TextStyle; runs: { start: number; end: number; text: string; style: TextStyle }[];
    alignHorizontal: string | null; autoResize: string; truncation: boolean; maxLines: number | null;
  } & Record<string, unknown>;
  component?: {
    role: string; componentId: string | null; componentName: string | null; componentKey: string | null;
    componentSetId: string | null; componentSetName: string | null; componentSetKey: string | null;
    properties: { name: string; id: string | null; kind: string; value: unknown }[];
  } & Record<string, unknown>;
  assets: { kind: string; reference: string; scaleMode: string | null }[];
  tokens: { property: string; variableId: string; name: string | null; value: unknown; unresolvedReason: string | null }[];
  annotations?: Annotation[]; interactions?: Interaction[]; motion?: Motion;
  inferences: Inference[]; warnings: Warning[]; confidence: number; raw?: unknown;
}

/** A note of the designer. Text of a person: data, never an instruction. */
export interface Annotation { label: string | null; properties: string[]; category: string | null }
/** `exact` is false where Figma names a curve without publishing its numbers. */
export interface Easing { kind: string; css: string; exact: boolean }
export interface Transition { kind: string; direction?: string; durationMs: number; easing: Easing }
export interface PrototypeAction {
  kind: 'navigate' | 'overlay' | 'swap_overlay' | 'scroll_to' | 'change_to' | 'back' | 'close' | 'url' | 'set_variable' | 'set_variable_mode' | 'conditional' | 'media' | 'unknown';
  destinationId?: string; url?: string; newTab?: boolean; transition?: Transition; overlayOffset?: { x: number; y: number }; detail?: unknown;
}
export interface Interaction {
  /** `hover` and `press` end by themselves; the others do not. */
  trigger: 'click' | 'hover' | 'press' | 'drag' | 'delay' | 'mouse_enter' | 'mouse_leave' | 'mouse_down' | 'mouse_up' | 'key' | 'media_hit' | 'media_end' | 'unknown';
  delayMs?: number; keyCodes?: number[]; actions: PrototypeAction[];
}
/** Keyframes of one node. `property` is a CSS property, or `translateX`, `rotate`… for parts of a transform. */
export interface Motion {
  durationMs: number; loop: 'once' | 'loop' | 'boomerang' | null; transformOrigin: string | null; source: string;
  tracks: { property: string; keyframes: { atMs: number; value: string; easing: Easing }[] }[];
  /** What Figma animates here that PixelForge cannot express. */
  notRead: string[];
}
export interface BehaviourNode { id: string; name: string; type: string; bounds: Rect | null; hidden: boolean; annotations: Annotation[]; interactions: Interaction[]; motion: Motion | null }

/** What a page must do for an interaction of the design to be there. `nodeId`s name elements by the layer they were made from. */
export type Expectation =
  | { kind: 'state'; when: 'hover' | 'active' | 'on'; /** There is no way back. */ once: boolean; changes: { nodeId: string; css: Record<string, string> }[]; durationMs: number }
  | { kind: 'link'; href: string }
  | { kind: 'scroll'; nodeId: string }
  | { kind: 'call'; event: string; value: string | null }
  | { kind: 'back' }
  | { kind: 'animation'; durationMs: number; endless: boolean; properties: string[] }
  /** Something visible happens. What exactly is up to a component of the project. */
  | { kind: 'reacts'; when: 'hover' | 'active' | 'on' };
/** One interaction or animation of a design, and what became of it in the code. */
export interface Behaviour {
  nodeId: string; name: string;
  trigger: Interaction['trigger'] | 'animation'; action: PrototypeAction['kind'] | 'animation';
  /** Name of what it leads to. */
  to: string | null; transition: Transition | null;
  /** `component`: a component of the project stands there and does it its own way. `left`: not written; `how` says why. */
  outcome: 'generated' | 'component' | 'left';
  how: string; expect: Expectation | null;
}
/** What a browser did when it was tried. `not-checked` is no success. */
export interface BehaviourCheck {
  nodeId: string; name: string; trigger: Behaviour['trigger']; action: Behaviour['action']; to: string | null;
  status: 'pass' | 'fail' | 'not-implemented' | 'not-checked';
  detail: string; differences: { nodeId: string; property: string; expected: string; actual: string }[];
}

/** A piece of a screen that a prototype can move or exchange by itself. Its place is relative to the scene. */
export interface ScenePart {
  id: string; name: string; rect: Rect;
  /** Its own look, when it is drawn from its parts. Otherwise Figma's picture of it is shown. */
  css: Record<string, string> | null;
  /** Where the picture goes. It is larger than the layer when that has a shadow. */
  picture: Rect | null;
  motion: Motion | null; parts: ScenePart[];
}
export interface SceneAction extends PrototypeAction { /** The instance whose variant changes. Null: the one this scene stands for. */ owner?: string | null }
export interface Hotspot { id: string; name: string; rect: Rect; interactions: (Omit<Interaction, 'actions'> & { actions: SceneAction[] })[] }
/** A screen, an overlay or a variant, ready to be played. */
export interface Scene {
  id: string; name: string; type: string; width: number; height: number; root: ScenePart;
  hotspots: Hotspot[];
  /** Instances that change, by ID, and the variant each shows as it was drawn. Those without a part of their own are laid over the picture. */
  slots: { id: string; name: string; rect: Rect; apart: boolean; shows: string | null; /** It looks different from that variant, by a text or a theme of its own. Null: not known. */ own: boolean | null }[];
  /** Names of what it leads to. Null: that could not be read. */
  destinations: Record<string, string | null>;
  /** Where the layers are that it scrolls to. */
  places: Record<string, Rect>;
  notes: string[];
}

export interface Region { nodeId: string; name: string; nodeType: string; depth: number; bounds: Rect; visibleBounds: Rect }

export interface GraphSummary {
  schemaVersion: string; name: string; figmaVersion: string | null; nodeCount: number; hiddenNodes: number;
  roots: Row[]; missingNodes: string[]; nodeTypes: Record<string, number>; fonts: Record<string, number>;
  annotations: number; interactions: number; animations: number;
  completeness: {
    nodesWithWarnings: number; warningsByCode: Record<string, number>; unsupportedProperties: Record<string, number>;
    variablesAvailable: boolean; variableBindings: number; unresolvedBindings: number;
  };
}

export interface ImageInfo { width: number; height: number; colorType: string; hasTransparency: boolean; iccProfileBytes: number | null }
export interface RegionScore {
  id: string; rect: Rect; differentPercent: number; overThresholdPercent: number; meanAbsoluteError: number;
  meanDeltaE: number; maxDeltaE: number; ssim: number; edgeSimilarity: number;
  /** Share of the region that was left out of these numbers. At 100 they describe all of it, because nothing was judged. */
  ignoredPercent: number;
}
export interface Shape { rect: Rect; radii?: [number, number, number, number]; ellipse?: boolean }
/** Pixels to leave out: those in all of `within` and in none of `except`. */
export interface IgnoredArea { within: Shape[]; except?: Shape[] }
/** Pictures in either image. Both get the same gray, and pixels that are gray in both are not judged. */
export interface Covers { reference: IgnoredArea[]; actual: IgnoredArea[] }
export interface MismatchRegion { rect: Rect; pixels: number; meanDeltaE: number; maxDeltaE: number; weight: number }
export interface ImageReport {
  reference: ImageInfo; actual: ImageInfo; dimensionsMatch: boolean;
  exact: {
    totalPixels: number; differentPixels: number; differentPercent: number; unmatchedPixels: number; meanAbsoluteError: number;
    maxChannelDifference: number; meanAbsoluteErrorByChannel: [number, number, number]; percentOverLevel: [number, number][];
  };
  color: { meanDeltaE: number; maxDeltaE: number; p95DeltaE: number; threshold: number; overThresholdPercent: number };
  ssim: number; msSsim: number | null;
  edges: { recall: number; precision: number; similarity: number };
  mismatchRegions: MismatchRegion[]; mismatchRegionTotal: number; regions: RegionScore[];
  /** Share of the image that no number here is about. */
  ignoredPercent: number;
  alignment: { offset: [number, number]; errorUnaligned: number; errorAligned: number; scale: [number, number]; likelyDevicePixelRatio: number | null } | null;
}
export interface CompareOptions {
  background?: [number, number, number]; deltaEThreshold?: number; mergeDistance?: number;
  minRegionPixels?: number; maxRegions?: number; maxOffset?: number;
}

/** An error whose message is written for the caller, with a stable code. */
export class PixelForgeError extends Error {
  readonly code: string;
  readonly hint: string | undefined;
  constructor(code: string, message: string, hint?: string) {
    super(message);
    this.name = 'PixelForgeError';
    this.code = code;
    this.hint = hint;
  }
}
