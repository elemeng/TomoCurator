import type {
  SaveAllResult,
  ScanConfig,
  SelectionState,
  TiltSeries,
} from "./types";

// API base URL — empty = same origin (production, backend serves frontend)
// Set NEXT_PUBLIC_API_BASE for dev mode (e.g. http://localhost:8000)
const API_BASE = process.env.NEXT_PUBLIC_API_BASE || "";

// ==================== Project / Scan ====================

/** Scan a project directory for mdoc files.
 *
 * The backend streams the scan as NDJSON: one `{type:"tiltSeries", tiltSeries}`
 * line per parsed mdoc (so callers can display cards + placeholders while the
 * scan is still running), followed by `{type:"done", total}`. Older backends
 * returning a single JSON object are still handled.
 */
export interface ScanStatus {
  phase: "indexing-images" | "scanning-mdocs";
  detail?: Record<string, unknown>;
}

export async function scanProject(
  config: ScanConfig,
  onTiltSeries?: (ts: TiltSeries) => void,
  onStatus?: (status: ScanStatus) => void,
): Promise<TiltSeries[]> {
  const response = await fetch(`${API_BASE}/api/mdoc/scan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Scan failed: ${response.status} - ${errorText}`);
  }

  const contentType = response.headers.get("content-type") || "";
  if (!contentType.includes("ndjson") || !response.body) {
    const data = await response.json();
    // Handle both camelCase and snake_case responses
    const series: TiltSeries[] =
      data.tilt_series || data.tiltSeries || [];
    for (const ts of series) onTiltSeries?.(ts);
    return series;
  }

  const series: TiltSeries[] = [];
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const message = JSON.parse(trimmed) as {
        type?: string;
        tiltSeries?: TiltSeries;
        phase?: ScanStatus["phase"];
        detail?: Record<string, unknown>;
      };
      if (message.type === "tiltSeries" && message.tiltSeries) {
        series.push(message.tiltSeries);
        onTiltSeries?.(message.tiltSeries);
      } else if (message.type === "status" && message.phase) {
        onStatus?.({ phase: message.phase, detail: message.detail });
      }
    } catch (e) {
      console.warn("Failed to parse scan stream line:", e);
    }
  };

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newlineIndex: number;
    while ((newlineIndex = buffer.indexOf("\n")) >= 0) {
      handleLine(buffer.slice(0, newlineIndex));
      buffer = buffer.slice(newlineIndex + 1);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) handleLine(buffer);

  return series;
}

/** List all tilt series */
export async function listTiltSeries(): Promise<TiltSeries[]> {
  const response = await fetch(`${API_BASE}/api/mdoc/list`);
  if (!response.ok) throw new Error("Failed to list tilt series");
  return response.json();
}

// ==================== File Browser ====================

/** Get user home directory */
export async function fetchUserHome(): Promise<string> {
  const response = await fetch(`${API_BASE}/api/files/user-home`);
  if (!response.ok) throw new Error("Failed to fetch user home");
  const data = await response.json();
  return data.home;
}

/** List directory contents */
export async function listDirectory(
  path: string,
): Promise<{ name: string; type: "dir" | "file" }[]> {
  const response = await fetch(
    `${API_BASE}/api/files/list?path=${encodeURIComponent(path)}`,
  );
  if (!response.ok) throw new Error("Failed to list directory");
  const data = await response.json();
  return data.entries || [];
}

// ==================== Preview ====================

/** Preferred preview image format (lossless WebP is much smaller/faster than PNG). */
export const PREVIEW_FORMAT = "webp";

/** Fetch a preview image for a frame, returning the blob and its disk cache mtime. */
export async function fetchPng(
  tsId: string,
  zIndex: number,
  bin = 8,
): Promise<{ blob: Blob; pngMtime: number }> {
  const response = await fetch(
    `${API_BASE}/api/preview/${
      encodeURIComponent(tsId)
    }/${zIndex}?bin=${bin}&format=${PREVIEW_FORMAT}`,
  );
  if (!response.ok) {
    const message = (await response.text()).trim();
    throw new Error(message || `Failed to fetch preview (${response.status})`);
  }
  const blob = await response.blob();
  const pngMtime = parseInt(response.headers.get("x-png-mtime") || "0", 10);
  return { blob, pngMtime };
}

export interface WarmResult {
  frames: { zIndex: number; mtime: number }[];
  rendered: number;
  total: number;
  errors: { zIndex: number; error: string }[];
}

/** Ask the backend to render all missing previews of one tilt series in
 *  parallel, and return per-frame disk mtimes plus per-frame errors. */
export async function warmPreviews(tsId: string, bin = 8): Promise<WarmResult> {
  const response = await fetch(
    `${API_BASE}/api/preview/${encodeURIComponent(tsId)}/warm?bin=${bin}&format=${PREVIEW_FORMAT}`,
    { method: "POST" },
  );
  if (!response.ok) {
    const message = (await response.text()).trim();
    throw new Error(message || `Failed to warm previews (${response.status})`);
  }
  return response.json();
}

// ==================== Save / Delete ====================

/** Save all mdoc changes.
 *  Builds the selections payload from the current effective frame state
 *  (original frame.selected + any user overrides in selectionsState).
 *  This ensures auto-unselected frames (e.g. missing MRC files) are saved. */
export async function saveAll(
  tiltSeries: TiltSeries[],
  selectionsState: SelectionState,
  deletePaths?: string[],
): Promise<SaveAllResult> {
  // Build selections payload from the current effective frame state.
  // For each TS, compute the effective selection for every frame by
  // combining the original frame.selected with any user overrides.
  const selectionsPayload: Record<string, Record<number, boolean>> = {};

  for (const ts of tiltSeries) {
    const tsOverrides = selectionsState.get(ts.mdocPath);
    const effective: Record<number, boolean> = {};
    for (const frame of ts.frames) {
      const override = tsOverrides?.get(frame.zIndex);
      effective[frame.zIndex] = override ?? frame.selected;
    }
    selectionsPayload[ts.mdocPath] = effective;
  }

  // Send save request
  const response = await fetch(`${API_BASE}/api/mdoc/save-all`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ selections: selectionsPayload }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Save all failed: ${errorText}`);
  }

  const saveResult = await response.json();

  // Handle deletions if any
  let deleteResult = { deleted: [] as string[], failed: [] as string[] };
  let deleteOk = true;
  if (deletePaths && deletePaths.length > 0) {
    const deleteResponse = await fetch(`${API_BASE}/api/mdoc/delete-all`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mdoc_paths: deletePaths }),
    });

    if (deleteResponse.ok) {
      deleteResult = await deleteResponse.json();
    }
    deleteOk = deleteResponse.ok;
  }

  return {
    success: saveResult.success && (!deletePaths || deletePaths.length === 0 || deleteOk),
    saved: saveResult.saved || [],
    failed: [...(saveResult.failed || []), ...(deleteResult.failed || [])],
    deleted: deleteResult.deleted || [],
    message: saveResult.success
      ? saveResult.message
      : `Save succeeded, but delete had errors: ${deleteResult.failed?.join(", ") || "unknown"}`,
  };
}
