/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import { RGBA } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import { Controls } from "../controls"

const theme = {
  text: RGBA.fromHex("#111111"),
  textMuted: RGBA.fromHex("#777777"),
  success: RGBA.fromHex("#1a7f37"),
  warning: RGBA.fromHex("#9a6700"),
}

test("controls keep their position and change color with the state", async () => {
  const [status, setStatus] = createSignal<"loading" | "playing" | "paused">("loading")
  let toggles = 0
  const speeds: number[] = []
  const output = await testRender(
    () => (
      <box width="100%" flexDirection="row" justifyContent="space-between">
        <text>usage</text>
        <Controls
          api={{ theme: { current: theme } } as unknown as TuiPluginApi}
          status={status()}
          rate={1.9}
          step={0.1}
          onToggle={() => toggles++}
          onSpeed={(delta) => speeds.push(delta)}
        />
      </box>
    ),
    { width: 100, height: 1 },
  )
  const state = () =>
    output.captureSpans().lines[0].spans.find((span) => /loading|playing|paused/.test(span.text))!
  const frame = async () => {
    await output.renderOnce()
    return output.captureCharFrame().split("\n")[0]
  }
  try {
    const loading = await frame()
    setStatus("playing")
    const playing = await frame()
    expect(state().bg.toInts()).toEqual(theme.success.toInts())
    setStatus("paused")
    const paused = await frame()
    expect(state().bg.toInts()).toEqual(theme.warning.toInts())

    expect(playing).toContain("playing  - 1.9x +")
    for (const line of [loading, paused]) {
      expect(line.indexOf("- 1.9x +")).toBe(playing.indexOf("- 1.9x +"))
    }
    expect(paused.indexOf("paused")).toBe(playing.indexOf("playing"))

    await output.mockMouse.click(paused.indexOf("paused"), 0)
    await output.mockMouse.click(paused.indexOf("+"), 0)
    expect(paused).not.toContain("stop")
    expect([toggles, speeds]).toEqual([1, [0.1]])
  } finally {
    output.renderer.destroy()
  }
})
