"use client";

import { useEffect } from "react";
import type { ToastOptions, ToastType } from "@/components/arc/toast-stack/toast-stack";
import { ToastStack, ToastStackProvider, useToastStack } from "@/components/arc/toast-stack/toast-stack";

type ToastFn = {
  success: (title: string, opts?: { description?: string }) => void;
  error: (title: string, opts?: { description?: string }) => void;
  info: (title: string, opts?: { description?: string }) => void;
  warning: (title: string, opts?: { description?: string }) => void;
};

let showToast: ((options: ToastOptions) => string) | null = null;

function emit(type: ToastType, title: string, opts?: { description?: string }) {
  showToast?.({ type, title, description: opts?.description });
}

/** Toast API backed by the ARC UI toast stack. */
export const toast: ToastFn = {
  success: (title, opts) => emit("success", title, opts),
  error: (title, opts) => emit("error", title, opts),
  info: (title, opts) => emit("info", title, opts),
  warning: (title, opts) => emit("warning", title, opts),
};

function ToastBridge() {
  const stack = useToastStack();
  useEffect(() => {
    showToast = stack.toast;
    return () => {
      showToast = null;
    };
  }, [stack.toast]);
  return null;
}

/** Mounts the ARC toast stack and connects the module-level `toast` helper. */
export function Toaster() {
  return (
    <ToastStackProvider>
      <ToastBridge />
      <ToastStack position="bottom-right" label="Notifications" />
    </ToastStackProvider>
  );
}
