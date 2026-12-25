import type {
  SaveAllResult,
  ScanConfig,
  SelectionState,
  TiltSeries,
} from "./types";

// Empty = same origin (production, backend serves frontend; dev via Vite proxy).
const API_BASE = import.meta.env.VITE_API_BASE || "";

// ==================== Project / Scan ====================

/** Scan a project directory for mdoc files (NDJSON stream: one tiltSeries per line). */
export interface ScanStatus {
  phase: "scanning-mdocs";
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
    const series: TiltSeries[] = data.tilt_series || data.tiltSeries || [];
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

export async function fetchUserHome(): Promise<string> {
  const response = await fetch(`${API_BASE}/api/files/user-home`);
  if (!response.ok) throw new Error("Failed to fetch user home");
  const data = await response.json();
  return data.home;
}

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

export const PREVIEW_FORMAT = "webp";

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

// ==================== Save / Delete ====================

export async function saveAll(
  tiltSeries: TiltSeries[],
  selectionsState: SelectionState,
  deletePaths?: string[],
): Promise<SaveAllResult> {
  const deletedSet = new Set(deletePaths ?? []);

  const selectionsPayload: Record<string, Record<number, boolean>> = {};

  for (const ts of tiltSeries) {
    if (deletedSet.has(ts.mdocPath)) continue;
    const tsOverrides = selectionsState.get(ts.mdocPath);
    const effective: Record<number, boolean> = {};
    for (const frame of ts.frames) {
      const override = tsOverrides?.get(frame.zIndex);
      effective[frame.zIndex] = override ?? frame.selected;
    }
    selectionsPayload[ts.mdocPath] = effective;
  }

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
    deleted: [...(saveResult.deleted || []), ...(deleteResult.deleted || [])],
    message: saveResult.message,
  };
}
