import { expect, test } from "bun:test"
import type { Message, Part } from "@opencode-ai/sdk/v2"
import { answerFrom, finalAnswer, inReading, resumes } from "../answer"

const message = (id: string, role: "user" | "assistant") => ({ id, role }) as Message
const text = (id: string, value: string, synthetic?: boolean) => ({ id, type: "text", text: value, synthetic }) as Part
const tool = (id: string) => ({ id, type: "tool" }) as Part

test("reads only the text after the last tool call of the last answering message", () => {
  const parts: Record<string, Part[]> = {
    u1: [text("u1-text", "fix the router")],
    a1: [text("progress", "Let me check the router."), tool("t1")],
    a2: [
      text("more-progress", "Found it, editing."),
      tool("t2"),
      text("final-1", "Fixed."),
      text("final-2", "Tests pass."),
    ],
  }
  const messages = [message("u1", "user"), message("a1", "assistant"), message("a2", "assistant")]
  expect(finalAnswer(messages, (id) => parts[id] ?? [])).toEqual({
    messageID: "a2",
    parts: [
      { messageID: "a2", partID: "final-1" },
      { messageID: "a2", partID: "final-2" },
    ],
  })
})

test("falls back to an earlier message while the current step has no answer text yet", () => {
  const parts: Record<string, Part[]> = {
    a1: [text("answer", "Here is the summary.")],
    u2: [text("u2-text", "now do the other thing")],
    a2: [text("progress", "Looking."), tool("t1")],
    a3: [text("blank", "  "), text("synthetic", "injected", true)],
  }
  const messages = [
    message("a1", "assistant"),
    message("u2", "user"),
    message("a2", "assistant"),
    message("a3", "assistant"),
  ]
  expect(finalAnswer(messages, (id) => parts[id] ?? [])).toEqual({
    messageID: "a1",
    parts: [{ messageID: "a1", partID: "answer" }],
  })
})

test("play resumes a paused older message until a newer answer arrives", () => {
  const older = { sessionID: "s1", messageID: "a1", latest: "a5" }
  expect(resumes(older, { sessionID: "s1", messageID: "a5" })).toBe(true)
  expect(resumes(older, { sessionID: "s1", messageID: "a1" })).toBe(true)
  expect(resumes(older, undefined)).toBe(true)
  expect(resumes(older, { sessionID: "s1", messageID: "a6" })).toBe(false)
  expect(resumes(older, { sessionID: "s2", messageID: "a5" })).toBe(false)
})

test("a click on another message is not in the open reading even when the part index matches", () => {
  // V2 numbers parts per message, so two answers commonly both have text at part 1.
  const segments = [{ messageID: "a1", partID: "1" }]
  expect(inReading(segments, { messageID: "a1", partID: "1" })).toBe(true)
  expect(inReading(segments, { messageID: "a2", partID: "1" })).toBe(false)
})

// The "palantir history blog" session: V2 starts a new assistant message after every tool call.
const turn = () => {
  const parts: Record<string, Part[]> = {
    u1: [text("0", "tidy chapter 3")],
    a1: [text("0", "Meanwhile I'll make the edits."), tool("1")],
    a2: [tool("0"), text("1", "Looking at the ending."), tool("2")],
    a3: [text("0", "I've made two edits."), text("1", "Chapter 3 is reopening.")],
    u2: [text("0", "tldr")],
    a4: [text("0", "Removed the screenshot.")],
  }
  const messages = ["u1", "a1", "a2", "a3", "u2", "a4"].map((id) => message(id, id.startsWith("u") ? "user" : "assistant"))
  return { messages, parts: (id: string) => parts[id] ?? [] }
}

test("a click on progress text keeps reading across the tool calls to the end of the turn", () => {
  const { messages, parts } = turn()
  expect(answerFrom(messages, parts, { messageID: "a1", partID: "0" })).toEqual({
    messageID: "a1",
    parts: [
      { messageID: "a1", partID: "0" },
      { messageID: "a2", partID: "1" },
      { messageID: "a3", partID: "0" },
      { messageID: "a3", partID: "1" },
    ],
  })
})

test("a click does not read into the next turn", () => {
  const { messages, parts } = turn()
  expect(answerFrom(messages, parts, { messageID: "a3", partID: "1" }).parts).toEqual([
    { messageID: "a3", partID: "0" },
    { messageID: "a3", partID: "1" },
  ])
})

test("a click on a later part of the final answer still reads the whole answer, from its first part", () => {
  const { messages, parts } = turn()
  expect(answerFrom(messages, parts, { messageID: "a4", partID: "0" })).toEqual(finalAnswer(messages, parts)!)
})
