/** Shapes produced by the Rust core. Field meanings are documented in `crates/`. */

export interface Rect { x: number; y: number; width: number; height: number }

export interface Row {
  id: string; type: string; name: string; depth: number; bounds: Rect | null; children: number;
  text?: string; component?: string; hidden?: boolean; warnings?: number;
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
    componentSetId: string | null; componentSetName: string | null;
    properties: { name: string; id: string | null; kind: string; value: unknown }[];
  } & Record<string, unknown>;
  assets: { kind: string; reference: string; scaleMode: string | null }[];
  tokens: { property: string; variableId: string; name: string | null; value: unknown; unresolvedReason: string | null }[];
  inferences: Inference[]; warnings: Warning[]; confidence: number; raw?: unknown;
}

export interface Region { nodeId: string; name: string; nodeType: string; depth: number; bounds: Rect; visibleBounds: Rect }

export interface GraphSummary {
  schemaVersion: string; name: string; figmaVersion: string | null; nodeCount: number; hiddenNodes: number;
  roots: Row[]; missingNodes: string[]; nodeTypes: Record<string, number>; fonts: Record<string, number>;
  completeness: {
    nodesWithWarnings: number; warningsByCode: Record<string, number>; unsupportedProperties: Record<string, number>;
    variablesAvailable: boolean; variableBindings: number; unresolvedBindings: number;
  };
}

export interface ImageInfo { width: number; height: number; colorType: string; hasTransparency: boolean; iccProfileBytes: number | null }
export interface RegionScore {
  id: string; rect: Rect; differentPercent: number; overThresholdPercent: number; meanAbsoluteError: number;
  meanDeltaE: number; maxDeltaE: number; ssim: number; edgeSimilarity: number;
}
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
