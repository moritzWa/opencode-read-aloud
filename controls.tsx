/** @jsxImportSource @opentui/solid */
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import { RGBA, TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createEffect, createSignal, onCleanup, Show } from "solid-js"

const COMPACT_BELOW = 80

// Every label has the same width, so the buttons stay put when the state changes.
const LABELS = { idle: " stopped ", loading: " loading ", playing: " playing ", paused: " paused  " } as const

/** Columns the footer controls occupy, so other footer badges can leave them room. */
function footerReserved() {
  const key = Symbol.for("opencode.footer.reserved")
  const store = globalThis as unknown as Record<symbol, ReturnType<typeof createSignal<number>>>
  return (store[key] ??= createSignal(0))
}

export function Controls(props: {
  api: TuiPluginApi
  status: keyof typeof LABELS
  rate: number
  step: number
  onToggle: () => void
  onSpeed: (delta: number) => void
  onStop: () => void
}) {
  const theme = () => props.api.theme.current
  const dimensions = useTerminalDimensions()
  // The prompt row has no room to spare on a narrow terminal, so only the
  // essentials stay; the palette commands still cover the rest.
  const full = () => dimensions().width >= COMPACT_BELOW
  const color = () =>
    props.status === "playing" ? theme().success : props.status === "paused" ? theme().warning : theme().textMuted
  const rate = () => props.rate.toFixed(2).replace(/0$/, "") + "x"
  createEffect(() => {
    const parts = full() ? [LABELS[props.status], "-", rate(), "+", "stop"] : [LABELS[props.status], rate()]
    footerReserved()[1](parts.join(" ").length + 1)
  })
  onCleanup(() => footerReserved()[1](0))
  return (
    <box flexDirection="row" gap={1} flexShrink={0}>
      <text
        fg={readable(color())}
        bg={color()}
        attributes={TextAttributes.BOLD}
        wrapMode="none"
        flexShrink={0}
        onMouseUp={props.onToggle}
      >
        {LABELS[props.status]}
      </text>
      <Show when={full()}>
        <text fg={theme().textMuted} wrapMode="none" flexShrink={0} onMouseUp={() => props.onSpeed(-props.step)}>
          -
        </text>
      </Show>
      <text fg={theme().text} wrapMode="none" flexShrink={0}>{rate()}</text>
      <Show when={full()}>
        <text fg={theme().textMuted} wrapMode="none" flexShrink={0} onMouseUp={() => props.onSpeed(props.step)}>
          +
        </text>
        <text fg={theme().textMuted} wrapMode="none" flexShrink={0} onMouseUp={props.onStop}>
          stop
        </text>
      </Show>
    </box>
  )
}

// The theme background can be transparent, so it is no safe text color here.
function readable(color: RGBA) {
  return RGBA.fromHex(0.299 * color.r + 0.587 * color.g + 0.114 * color.b > 0.55 ? "#000000" : "#ffffff")
}
