/** @jsxImportSource @opentui/solid */
import type { TuiPlugin, TuiPluginApi } from "@opencode-ai/plugin/tui"
import { RGBA, type KeyEvent, type MarkdownRenderable, type Renderable } from "@opentui/core"
import { createBindingLookup } from "@opentui/keymap/extras"
import { useTerminalDimensions } from "@opentui/solid"
import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { answerFrom, finalAnswer, inReading, isAnswerText, resumes, type PartRef } from "./answer"
import { follower } from "./follow"
import { pieces } from "./language"
import { notifyReadAloud } from "./agentview"
import { remote } from "./media"
import { clearPrepared, configure, load, log, play, prefetch, warm, type Clip, type Playback } from "./player"
import { build, source, wordAt, type Script } from "./script"
import { blocks, clear, markdowns, pick, show, transcript, type Block, type Spot } from "./view"

const id = "opencode-read-aloud"

const command = {
  toggle: "speech.toggle",
  pause: "speech.pause",
  stop: "speech.stop",
  restart: "speech.restart",
  faster: "speech.faster",
  slower: "speech.slower",
} as const

// Option names match the keybind names the speech feature had in OpenCode's own config.
const keybindNames = {
  speech_toggle: command.toggle,
  speech_pause: command.pause,
  speech_stop: command.stop,
  speech_restart: command.restart,
  speech_faster: command.faster,
  speech_slower: command.slower,
}

const defaultKeybinds = {
  speech_toggle: "ctrl+s",
  speech_pause: "none",
  speech_stop: "none",
  speech_restart: "none",
  speech_faster: "none",
  speech_slower: "none",
}

const SLOTS = { right: "session_prompt_right", footer: "session_prompt_footer" } as const

const COMPACT_BELOW = 80

const KV_RATE = "speech_speed"
const DEFAULT_RATE = 1.7
const TICK_MS = 40
const STEP = 0.1
// Resuming a beat early makes the first word after a pause audible again.
const RESUME_REWIND = 0.4
// Option+click needs a handler on every answer, including ones loaded from
// history in one batch before any event arrives, so they are also swept for.
const SWEEP_MS = 2000

type Segment = Block & { partID: string; messageID: string; index: number }

type Status = "idle" | "loading" | "playing" | "paused"

type Reading = {
  sessionID: string
  messageID: string
  // The latest answer when this reading was opened, so play keeps resuming an older
  // message until a newer answer arrives.
  latest?: string
  segments: Segment[]
  script: Script
  clip: Clip
  position: number
  word: number
  playback?: Playback
  timer?: ReturnType<typeof setInterval>
  // The output gets a fresh engine on its first two stalls; a third ends the reading.
  stalls: number
}

const tui = (async (api, options) => {
  const opts = options ?? {}
  const placement = opts.placement === "footer" ? "footer" : "right"
  configure(opts)
  const keys = createBindingLookup<Renderable, KeyEvent>(
    { ...defaultKeybinds, ...(record(opts.keybinds) ? opts.keybinds : {}) } as Record<string, string>,
    { commandMap: keybindNames },
  )

  let current: Reading | undefined
  let opening = 0
  const [rate, setRate] = createSignal(clampRate(api.kv.get(KV_RATE, DEFAULT_RATE)))
  const [status, setStatusSignal] = createSignal<Status>("idle")
  const [sessionID, setSessionID] = createSignal<string>()

  const media = remote((command) => {
    if (command === "stop") return stop()
    if (command === "pause") return pause()
    if (command === "play" && status() !== "paused") return
    void exclusive(step)
  })
  function setStatus(next: Status) {
    setStatusSignal(next)
    media.set(next === "loading" ? "playing" : next)
  }

  const fail = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    log("toast-error", { message })
    api.ui.toast({ variant: "error", message })
  }

  const highlight = record(opts.highlight) ? opts.highlight : {}
  const sentence = typeof highlight.sentence === "string" ? RGBA.fromHex(highlight.sentence) : undefined
  const word = typeof highlight.word === "string" ? RGBA.fromHex(highlight.word) : undefined
  const colors = () => ({ background: api.theme.current.background, primary: api.theme.current.primary, sentence, word })

  const follow = follower(
    () => api.renderer.root,
    () => api.theme.current,
  )

  /** The rendered markdown of a text part, found by its content since the host does not label it. */
  function viewOf(partID: string, messageID: string) {
    const rendered = api as TuiPluginApi & { renderedPart?: (messageID: string, partID: string) => Renderable | undefined }
    if (rendered.renderedPart) {
      const root = rendered.renderedPart(messageID, partID)
      return root && markdowns(root)[0]
    }
    const part = api.state.part(messageID).find((part) => part.id === partID)
    if (!part || part.type !== "text") return
    const text = part.text.trim()
    const root = transcript(api.renderer.root)
    return root && markdowns(root).find((view) => view.content === text)
  }

  // A second press while the first one is still waiting on the speech service or ffmpeg
  // would otherwise start a second playback on top of it.
  let busy = false
  async function exclusive(run: () => Promise<unknown>) {
    if (busy) return
    busy = true
    await run().finally(() => (busy = false))
  }

  async function step() {
    if (current?.playback) return pause()
    const answer = currentAnswer(api)
    if (current && resumes(current, answer)) return start(current.position - RESUME_REWIND)
    if (!answer) return api.ui.toast({ variant: "info", message: "No answer to read yet" })
    await open(answer)
  }

  async function jump(spot: Spot) {
    const reading = current
    if (!reading || !inReading(reading.segments, spot)) {
      const answer = answerAt(api, spot)
      return answer && open(answer, spot)
    }
    const from = await timeAt(reading, spot, resolve)
    if (from === undefined || current !== reading) return
    halt(reading)
    reading.word = -1
    reading.position = from
    await start(from)
  }

  function scriptOf(answer: { parts: PartRef[] }) {
    const segments = answer.parts.flatMap((ref) =>
      (blocks(viewOf(ref.partID, ref.messageID)) ?? []).map((block, index) => ({
        ...block,
        partID: ref.partID,
        messageID: ref.messageID,
        index,
      })),
    )
    return { segments, script: build(segments) }
  }

  // The first sentence is cached as soon as it is on screen, while the rest may still be streaming.
  // The spoken script comes from the rendered markdown, which can appear after the part event, so this retries.
  let prefetched = ""
  let seen = ""
  let missed = ""
  let disposed = false
  async function prepare(settled: boolean) {
    if (disposed) return
    const answer = currentAnswer(api)
    if (!answer) return
    const { script } = scriptOf(answer)
    if (!script.text) {
      if (missed === answer.messageID) return
      missed = answer.messageID
      log("prefetch-skip", { reason: "no-view" })
      return
    }
    const first = pieces(script.text, script.blocks)[0]
    const stable = settled || seen === script.text
    seen = script.text
    if (!first || (!stable && first.end >= script.text.length)) return
    const key = `${answer.messageID}\0${rate()}\0${script.text.slice(first.start, first.end)}`
    if (key === prefetched) return
    prefetched = key
    await warm()
    if (disposed) return
    if (await prefetch(script.text, script.blocks, undefined, rate())) prefetched = ""
  }

  async function open(answer: { sessionID: string; messageID: string; parts: PartRef[] }, spot?: Spot) {
    const began = performance.now()
    stop()
    const attempt = opening
    const latest = currentAnswer(api)?.messageID
    const { segments, script } = scriptOf(answer)
    if (!script.text) return api.ui.toast({ variant: "info", message: "Nothing to read in this answer" })
    setSessionID(answer.sessionID)
    setStatus("loading")
    const prepared = performance.now()
    const clip = await load(script.text, script.blocks).catch(fail)
    if (attempt !== opening) {
      await clip?.cancel()
      return
    }
    if (!clip) {
      held = false
      return setStatus("idle")
    }
    current = {
      sessionID: answer.sessionID,
      messageID: answer.messageID,
      latest,
      segments,
      script,
      clip,
      position: 0,
      word: -1,
      stalls: 0,
    }
    const reading = current
    const from = spot ? await timeAt(reading, spot, resolve) : 0
    if (current !== reading) return
    if (held) return hold(reading, from ?? 0)
    const loaded = performance.now()
    await start(from ?? 0)
    log("latency", {
      prepare: Math.round(prepared - began),
      load: Math.round(loaded - prepared),
      play: Math.round(performance.now() - loaded),
      total: Math.round(performance.now() - began),
    })
  }

  async function start(from: number) {
    const reading = current
    if (!reading) return
    held = false
    starting = true
    notifyReadAloud()
    const playback = await play(reading.clip, Math.max(0, from), rate())
      .catch(fail)
      .finally(() => (starting = false))
    if (!playback || current !== reading) return playback?.stop()
    if (held) {
      playback.stop()
      return hold(reading, from)
    }
    reading.playback = playback
    setStatus("playing")
    reading.timer = setInterval(() => tick(reading), TICK_MS)
    void playback.ended.then((how) => {
      if (reading.playback !== playback) return
      if (how === "stalled" && reading.stalls++ < 2) {
        reading.position = playback.position()
        halt(reading)
        return exclusive(() => start(reading.position - RESUME_REWIND))
      }
      if (how === "stalled") fail(new Error("The audio output stopped playing; check the output device"))
      if (reading.clip.error) fail(reading.clip.error)
      stop()
    })
  }

  // A pause that lands while audio is still loading or starting, as when
  // agentview hides the TUI right after ctrl+s, holds the reading once it is ready.
  let starting = false
  let held = false

  function pause() {
    const reading = current
    if (!reading?.playback) {
      if (starting || status() === "loading") held = true
      return
    }
    reading.position = reading.playback.position()
    halt(reading)
    follow.hide()
    setStatus("paused")
  }

  function hold(reading: Reading, from: number) {
    held = false
    reading.position = Math.max(0, from)
    setStatus("paused")
  }

  function stop() {
    opening++
    held = false
    if (current) {
      halt(current)
      void current.clip.cancel()
    }
    current = undefined
    clear()
    follow.reset()
    setStatus("idle")
  }

  /** The footer's stop: back to the start with the controls still up, so play reads it again. */
  function rewind() {
    const reading = current
    if (!reading) return stop()
    if (starting) held = true
    halt(reading)
    reading.position = 0
    reading.word = -1
    clear()
    follow.reset()
    setStatus("paused")
  }

  async function restart() {
    const answer = currentAnswer(api)
    if (!answer) return api.ui.toast({ variant: "info", message: "No answer to read yet" })
    await open(answer)
  }

  async function speed(delta: number) {
    setRate(clampRate(rate() + delta))
    api.kv.set(KV_RATE, rate())
    const reading = current
    if (!reading?.playback) return
    reading.position = reading.playback.position()
    halt(reading)
    await start(reading.position)
  }

  function tick(reading: Reading) {
    if (!reading.playback) return
    const index = wordAt(reading.script, reading.clip.starts, reading.playback.position())
    if (index < 0) return
    const word = reading.script.words[index]
    const sentence =
      reading.script.sentences.find((range) => range.start <= word.start && word.end <= range.end) ?? word
    const target = source(reading.script, word)
    const segment = reading.segments[target.segment]
    const node = resolve(segment)
    if (!node || routeSession(api) !== reading.sessionID || api.ui.dialog.open) return follow.hide()
    if (index !== reading.word) show(node, source(reading.script, sentence), target, colors(), segment.table)
    reading.word = index
    // Every tick, not only on a new word: the user can scroll while one is being spoken.
    follow.update({ node, offset: target.start })
  }

  /** Markdown may rebuild its blocks (a theme change does); look the node up again when it has. */
  function resolve(segment: Segment | undefined) {
    if (!segment) return
    if (!segment.node.isDestroyed) return segment.node
    const node = blocks(viewOf(segment.partID, segment.messageID))?.[segment.index]?.node
    if (node) segment.node = node
    return node
  }

  // Which part each rendered answer belongs to, for option+click.
  const adopted = new WeakMap<MarkdownRenderable, { partID: string; messageID: string }>()
  function sweep() {
    const session = routeSession(api)
    if (!session) return
    const root = transcript(api.renderer.root)
    if (!root) return
    const views = markdowns(root).filter((view) => !adopted.has(view))
    if (!views.length) return
    const parts = new Map<string, { partID: string; messageID: string }>()
    for (const message of api.state.session.messages(session)) {
      if (message.role !== "assistant") continue
      for (const part of api.state.part(message.id)) {
        if (isAnswerText(part)) parts.set(part.text.trim(), { partID: part.id, messageID: message.id })
      }
    }
    for (const view of views) {
      const rendered = api as TuiPluginApi & { renderedOwner?: (node: Renderable) => { partID: string; messageID: string } | undefined }
      const owner = rendered.renderedOwner ? rendered.renderedOwner(view) : parts.get(view.content)
      if (!owner) continue
      adopted.set(view, owner)
      view.onMouseUp = (event) => {
        const spot = pick(view, owner.partID, owner.messageID, event)
        if (spot) void exclusive(() => jump(spot))
      }
    }
  }

  let pending: ReturnType<typeof setTimeout> | undefined
  function schedule() {
    if (pending) return
    pending = setTimeout(() => {
      pending = undefined
      sweep()
      void prepare(false).catch((error) => log("prefetch-failed", { error: String(error) }))
    }, 120)
  }
  const retry = (settled: boolean) => void prepare(settled).catch((error) => log("prefetch-failed", { error: String(error) }))
  // Idle covers an answer whose only sentence never grew a second piece while streaming.
  const settle = () => {
    for (const delay of [200, 800, 2000]) setTimeout(() => retry(true), delay)
  }
  const offs = [
    api.event.on("message.part.updated", schedule),
    api.event.on("message.updated", schedule),
    api.event.on("session.idle", settle),
  ]
  void warm().catch((error) => log("warm-failed", { error: String(error) }))
  const timer = setInterval(() => {
    sweep()
    retry(false)
  }, SWEEP_MS)
  schedule()

  api.keymap.registerLayer({
    commands: [
      {
        name: command.toggle,
        title: "Read latest answer aloud / pause",
        category: "Speech",
        namespace: "palette",
        suggested: true,
        run() {
          void exclusive(step)
          return true
        },
      },
      {
        name: command.pause,
        title: "Pause reading aloud",
        category: "Speech",
        namespace: "palette",
        suggested: () => status() === "playing",
        run() {
          pause()
          return true
        },
      },
      {
        name: command.stop,
        title: "Stop reading aloud",
        category: "Speech",
        namespace: "palette",
        run() {
          stop()
          return true
        },
      },
      {
        name: command.restart,
        title: "Read answer from the start",
        category: "Speech",
        namespace: "palette",
        run() {
          void restart()
          return true
        },
      },
      {
        name: command.faster,
        title: "Read aloud faster",
        category: "Speech",
        namespace: "palette",
        suggested: () => status() !== "idle",
        run() {
          void speed(STEP)
          return true
        },
      },
      {
        name: command.slower,
        title: "Read aloud slower",
        category: "Speech",
        namespace: "palette",
        suggested: () => status() !== "idle",
        run() {
          void speed(-STEP)
          return true
        },
      },
    ],
    bindings: keys.gather("speech", Object.values(command)),
  })

  api.slots.register({
    order: 50,
    slots: {
      [SLOTS[placement]](_ctx: unknown, props: { session_id: string }) {
        // A bare Show here would make the slot host re-run on every status change.
        return (
          <box flexShrink={0}>
            <Show when={status() !== "idle" && sessionID() === props.session_id}>
              <Controls
                api={api}
                status={status()}
                rate={rate()}
                onToggle={() => void exclusive(step)}
                onSpeed={(delta) => void speed(delta)}
                onStop={rewind}
              />
            </Show>
          </box>
        )
      },
    } as any,
  })

  api.lifecycle.onDispose(() => {
    disposed = true
    clearInterval(timer)
    if (pending) clearTimeout(pending)
    for (const off of offs) if (typeof off === "function") off()
    stop()
    media.dispose()
    clearPrepared()
  })
}) satisfies TuiPlugin

/** Columns the footer controls occupy, so other footer badges can leave them room. */
function footerReserved() {
  const key = Symbol.for("opencode.footer.reserved")
  const store = globalThis as unknown as Record<symbol, ReturnType<typeof createSignal<number>>>
  return (store[key] ??= createSignal(0))
}

function Controls(props: {
  api: TuiPluginApi
  status: Status
  rate: number
  onToggle: () => void
  onSpeed: (delta: number) => void
  onStop: () => void
}) {
  const theme = () => props.api.theme.current
  const dimensions = useTerminalDimensions()
  // The prompt row has no room to spare on a narrow terminal, so only the
  // essentials stay; the palette commands still cover the rest.
  const full = () => dimensions().width >= COMPACT_BELOW
  const toggle = () => (props.status === "playing" ? "pause" : props.status === "loading" ? "loading..." : "play")
  const rate = () => props.rate.toFixed(2).replace(/0$/, "") + "x"
  createEffect(() => {
    const parts = full() ? [toggle(), "-", rate(), "+", "stop"] : [toggle(), rate()]
    footerReserved()[1](parts.join(" ").length + 1)
  })
  onCleanup(() => footerReserved()[1](0))
  return (
    <box flexDirection="row" gap={1} flexShrink={0}>
      <text fg={theme().accent} wrapMode="none" flexShrink={0} onMouseUp={props.onToggle}>
        {toggle()}
      </text>
      <Show when={full()}>
        <text fg={theme().textMuted} wrapMode="none" flexShrink={0} onMouseUp={() => props.onSpeed(-STEP)}>
          -
        </text>
      </Show>
      <text fg={theme().text} wrapMode="none" flexShrink={0}>{rate()}</text>
      <Show when={full()}>
        <text fg={theme().textMuted} wrapMode="none" flexShrink={0} onMouseUp={() => props.onSpeed(STEP)}>
          +
        </text>
        <text fg={theme().textMuted} wrapMode="none" flexShrink={0} onMouseUp={props.onStop}>
          stop
        </text>
      </Show>
    </box>
  )
}

function routeSession(api: TuiPluginApi) {
  const route = api.route.current
  if (route.name !== "session" || !route.params || typeof route.params.sessionID !== "string") return
  return route.params.sessionID
}

function currentAnswer(api: TuiPluginApi) {
  const sessionID = routeSession(api)
  if (!sessionID) return
  const answer = finalAnswer(api.state.session.messages(sessionID), api.state.part)
  return answer && { sessionID, ...answer }
}

function answerAt(api: TuiPluginApi, spot: Spot) {
  const sessionID = routeSession(api)
  if (!sessionID) return
  return { sessionID, ...answerFrom(api.state.session.messages(sessionID), api.state.part, spot) }
}

/** Start time of the first spoken word at or after the picked spot, waiting for it to stream in. */
async function timeAt(reading: Reading, spot: Spot, resolve: (segment: Segment) => Renderable | undefined) {
  const segment = reading.segments.findIndex(
    (segment) => segment.partID === spot.partID && resolve(segment) === spot.node,
  )
  if (segment < 0) return
  const { script, clip } = reading
  const char = script.segment.findIndex(
    (seg, index) => seg > segment || (seg === segment && script.offset[index] >= spot.offset),
  )
  const word = script.words.find((word) => word.end > char)
  if (char < 0 || !word) return
  clip.need(word.start)
  while (clip.starts[word.start] === undefined && !clip.done) await clip.next()
  return clip.starts[word.start]
}

function halt(reading: Reading) {
  clearInterval(reading.timer)
  reading.timer = undefined
  const playback = reading.playback
  reading.playback = undefined
  playback?.stop()
}

function clampRate(value: unknown) {
  const rate = typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_RATE
  return Math.round(Math.min(3, Math.max(0.5, rate)) * 100) / 100
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

export default {
  id,
  tui,
  // V2 discovers packages through the same /tui subpath as V1. Keep both
  // activation contracts on that module so either host resolves it correctly.
  async setup(context: unknown) {
    const { adapt } = await import("./v2-compat.js")
    const bridge = adapt(context)
    try {
      await tui(bridge.api, (context as { options: Record<string, unknown> }).options)
      return bridge.dispose
    } catch (error) {
      await bridge.dispose()
      throw error
    }
  },
}
