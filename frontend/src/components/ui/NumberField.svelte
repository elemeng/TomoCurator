<script lang="ts">
  let {
    value = $bindable(0),
    min,
    max,
    step = 1,
    label,
    class: className = "",
    onValueChange,
  }: {
    value?: number;
    min: number;
    max: number;
    step?: number;
    label: string;
    class?: string;
    onValueChange?: (value: number) => void;
  } = $props();

  function clamp(v: number) {
    return Math.min(max, Math.max(min, v));
  }

  function commit(v: number) {
    const next = clamp(v);
    if (next === value) return;
    value = next;
    onValueChange?.(next);
  }

  function onInput(e: Event) {
    const raw = (e.target as HTMLInputElement).value;
    const parsed = Number(raw);
    if (raw !== "" && Number.isFinite(parsed)) commit(parsed);
  }
</script>

<div class="nf {className}" role="group" aria-label={label}>
  <button
    type="button"
    aria-label="Decrease {label}"
    onclick={() => commit(value - step)}
    disabled={value <= min}
  >
    <svg viewBox="0 0 24 24" width="12" height="12" fill="none" aria-hidden="true">
      <path d="M5 12H19" stroke="currentColor" stroke-linecap="round" stroke-width="1.8" />
    </svg>
  </button>
  <input
    type="number"
    aria-label={label}
    {min}
    {max}
    {step}
    value={value}
    oninput={onInput}
  />
  <button
    type="button"
    aria-label="Increase {label}"
    onclick={() => commit(value + step)}
    disabled={value >= max}
  >
    <svg viewBox="0 0 24 24" width="12" height="12" fill="none" aria-hidden="true">
      <path d="M12 5V19M5 12H19" stroke="currentColor" stroke-linecap="round" stroke-width="1.8" />
    </svg>
  </button>
</div>
