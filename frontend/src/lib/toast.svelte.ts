export type ToastType = "success" | "info" | "warning" | "error";

export interface ToastItem {
  id: number;
  type: ToastType;
  title: string;
  description?: string;
}

let nextId = 1;

export const toasts = $state<ToastItem[]>([]);

function push(type: ToastType, title: string, description?: string) {
  const id = nextId++;
  toasts.push({ id, type, title, description });
  const ttl = type === "error" || type === "warning" ? 6000 : 4000;
  setTimeout(() => dismissToast(id), ttl);
}

export function dismissToast(id: number) {
  const index = toasts.findIndex((t) => t.id === id);
  if (index >= 0) toasts.splice(index, 1);
}

declare global {
  interface ToastShortcut {
    success: (title: string, opts?: { description?: string }) => void;
    error: (title: string, opts?: { description?: string }) => void;
    info: (title: string, opts?: { description?: string }) => void;
    warning: (title: string, opts?: { description?: string }) => void;
  }
}

/** Toast helpers: `toast.success(title, { description })` etc. */
export const toast = {
  success: (title: string, opts?: { description?: string }) =>
    push("success", title, opts?.description),
  error: (title: string, opts?: { description?: string }) =>
    push("error", title, opts?.description),
  info: (title: string, opts?: { description?: string }) =>
    push("info", title, opts?.description),
  warning: (title: string, opts?: { description?: string }) =>
    push("warning", title, opts?.description),
};
