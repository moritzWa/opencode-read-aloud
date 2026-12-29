/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { RGBA, SyntaxStyle, type ScrollBoxRenderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { follower } from "../follow"
import { blocks, markdowns } from "../view"

const theme = () => ({ background: RGBA.fromHex("#ffffff"), primary: RGBA.fromHex("#3333ff") })
const paragraphs = Array.from({ length: 20 }, (_, index) => `Paragraph number ${index}.`).join("\n\n")

test("follows the reading until the user scrolls away, then offers a way back", async () => {
  let scroll!: ScrollBoxRenderable
  const output = await testRender(
    () => (
      <scrollbox id="session:ses_fixture:transcript" ref={(el: ScrollBoxRenderable) => (scroll = el)} height={10}>
        <markdown content={paragraphs} internalBlockMode="top-level" syntaxStyle={SyntaxStyle.create()} />
      </scrollbox>
    ),
    { width: 60, height: 10 },
  )
  try {
    const deadline = Date.now() + 3000
    const nodes = () => blocks(markdowns(output.renderer.root)[0]) ?? []
    while ((nodes().length < 20 || !output.captureCharFrame().includes("number 0.")) && Date.now() < deadline) {
      await Bun.sleep(10)
      await output.renderOnce()
    }
    const follow = follower(() => output.renderer.root, theme)
    const read = async (index: number) => {
      follow.update({ node: nodes()[index].node, offset: 0 })
      await output.renderOnce()
      return output.captureCharFrame()
    }

    expect(await read(0)).not.toContain("back to reading")
    const following = await read(12)
    expect(following).toContain("Paragraph number 12.")
    expect(following).not.toContain("back to reading")

    scroll.scrollTo(0)
    await output.renderOnce()
    const away = await read(12)
    expect(away).toContain("Paragraph number 0.")
    expect(away).toContain("↓ back to reading")
    expect(await read(14)).toContain("Paragraph number 0.")
    expect(scroll.scrollTop).toBe(0)

    const lines = output.captureCharFrame().split("\n")
    const row = lines.findIndex((line) => line.includes("back to reading"))
    await output.mockMouse.click(lines[row].indexOf("back"), row)
    await output.renderOnce()
    expect(output.captureCharFrame()).toContain("Paragraph number 14.")
    expect(output.captureCharFrame()).not.toContain("back to reading")
    expect(await read(18)).toContain("Paragraph number 18.")

    scroll.scrollTo(0)
    await output.renderOnce()
    expect(await read(18)).toContain("back to reading")
    follow.hide()
    await output.renderOnce()
    expect(output.captureCharFrame()).not.toContain("back to reading")
  } finally {
    output.renderer.destroy()
  }
})
