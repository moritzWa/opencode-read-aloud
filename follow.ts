import { BoxRenderable, TextRenderable, type Renderable, type RGBA } from "@opentui/core"
import { nativeRow } from "./native-view"
import { transcript } from "./view"

type Spot = { node: Renderable; offset: number }
type Theme = { primary: RGBA; background: RGBA }

/**
 * Keeps the spoken line on screen until the user scrolls away from it, then
 * offers a button back instead. Scrolling it into view again resumes following.
 */
export function follower(root: () => Renderable, theme: () => Theme) {
  let following = true
  let last: Spot | undefined
  let button: BoxRenderable | undefined
  // Streaming text can push the line off a transcript that sticks to the bottom,
  // which is not the user scrolling away.
  let height = 0
  let pushed = false

  function hide() {
    button?.destroyRecursively()
    button = undefined
  }

  function reset() {
    following = true
    last = undefined
    height = 0
    pushed = false
    hide()
  }

  /** Called on every playback tick with where the spoken word is now. */
  function update(spot: Spot) {
    const scroll = transcript(root())
    if (!scroll || spot.node.isDestroyed) return hide()
    pushed =
      scroll.scrollHeight > height && height > 0 && scroll.scrollTop >= scroll.scrollHeight - scroll.viewport.height
    height = scroll.scrollHeight
    if (last && !last.node.isDestroyed) {
      if (onScreen(scroll.viewport, rows(last))) following = true
      else if (!pushed) following = false
    }
    const moved = last?.node !== spot.node
    last = spot
    const now = rows(spot)
    if (following && (moved || !onScreen(scroll.viewport, now))) reveal(spot)
    if (onScreen(scroll.viewport, rows(spot))) return hide()
    show(scroll.viewport, rows(spot).top < scroll.viewport.y)
  }

  /** Scrolls just enough to bring the whole block on screen, or the line of a block taller than it. */
  function reveal(spot: Spot) {
    const scroll = transcript(root())
    if (!scroll) return
    const view = scroll.viewport
    const block = spot.node.height <= view.height ? { top: spot.node.y, bottom: spot.node.y + spot.node.height } : rows(spot)
    if (block.top >= view.y && block.bottom <= view.y + view.height) return
    scroll.scrollBy(block.top - view.y - 1)
  }

  function back() {
    following = true
    if (!last || last.node.isDestroyed) return
    reveal(last)
    hide()
  }

  function show(view: Renderable, above: boolean) {
    const label = ` ${above ? "↑" : "↓"} back to reading `
    if (!button) {
      const host = root()
      button = new BoxRenderable(host.ctx, {
        id: "speech.back",
        position: "absolute",
        zIndex: 50,
        height: 1,
        onMouseDown: (event) => event.stopPropagation(),
        onMouseUp: (event) => {
          event.stopPropagation()
          back()
        },
      })
      button.add(new TextRenderable(host.ctx, { id: "speech.back.label", selectable: false, wrapMode: "none" }))
      host.add(button)
    }
    const text = button.getChildren()[0] as TextRenderable
    text.content = label
    text.fg = theme().background
    text.bg = theme().primary
    button.width = Bun.stringWidth(label)
    button.left = view.x + Math.max(0, Math.floor((view.width - Bun.stringWidth(label)) / 2))
    button.top = view.y + view.height - 1
  }

  return { update, reset, hide }
}

/** Screen rows of the spoken word: its own line where the block reports one, else the whole block. */
function rows(spot: Spot) {
  const row = nativeRow(spot.node, spot.offset)
  if (row === undefined) return { top: spot.node.y, bottom: spot.node.y + spot.node.height }
  return { top: row, bottom: row + 1 }
}

function onScreen(view: Renderable, range: { top: number; bottom: number }) {
  return range.bottom > view.y && range.top < view.y + view.height
}
