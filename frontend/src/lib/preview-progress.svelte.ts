/** Isolated load-progress store: progress updates only re-render the banner. */
export const loadProgress = $state<{
  loadingTs: string | null;
  done: number;
  total: number;
}>({ loadingTs: null, done: 0, total: 0 });

export function setLoadingSeries(tsId: string | null, total = 0) {
  if (tsId) {
    loadProgress.loadingTs = tsId;
    loadProgress.done = 0;
    loadProgress.total = total;
  } else {
    loadProgress.loadingTs = null;
    loadProgress.done = 0;
    loadProgress.total = 0;
  }
}

export function setLoadingProgress(done: number, total: number) {
  if (!loadProgress.loadingTs) return;
  if (loadProgress.done === done && loadProgress.total === total) return;
  loadProgress.done = done;
  loadProgress.total = total;
}
