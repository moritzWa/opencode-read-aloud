import type { Message, Part, TextPart } from "@opencode-ai/sdk/v2"

/**
 * The text a reader would call the answer: the last assistant message with text,
 * and only the text after its last tool call, so "let me check the router" style
 * progress lines from earlier steps are not read.
 */
export function finalAnswer(messages: readonly Message[], parts: (messageID: string) => readonly Part[]) {
  return messages
    .toReversed()
    .filter((message) => message.role === "assistant")
    .map((message) => ({
      messageID: message.id,
      parts: answerParts(parts(message.id)).map((partID) => ({ messageID: message.id, partID })),
    }))
    .find((answer) => answer.parts.length > 0)
}

export type PartRef = { messageID: string; partID: string }

/**
 * What to read when a word is clicked: the text from the clicked part to the end of its turn.
 * When the part is in its message's answer (the text after its last tool call), reading
 * starts at the answer's first part, so the cached audio is reused.
 * V2 starts a new assistant message after every tool call, so a turn's text is spread
 * over several messages and reading only the clicked one would stop at the next tool call.
 */
export function answerFrom(
  messages: readonly Message[],
  parts: (messageID: string) => readonly Part[],
  spot: PartRef,
) {
  const start = messages.findIndex((message) => message.id === spot.messageID)
  const turn = start < 0 ? [] : messages.slice(start, start + 1 + nextUser(messages.slice(start + 1)))
  return {
    messageID: spot.messageID,
    parts: turn
      .filter((message) => message.role === "assistant")
      .flatMap((message) => {
        const all = parts(message.id)
        return all
          .slice(message.id === spot.messageID ? firstFrom(all, spot.partID) : 0)
          .filter(isAnswerText)
          .map((part) => ({ messageID: message.id, partID: part.id }))
      }),
  }
}

function firstFrom(parts: readonly Part[], partID: string) {
  const answer = answerParts(parts)
  const first = answer.includes(partID) ? answer[0] : partID
  return Math.max(0, parts.findIndex((part) => part.id === first))
}

function nextUser(messages: readonly Message[]) {
  const index = messages.findIndex((message) => message.role === "user")
  return index < 0 ? messages.length : index
}

/**
 * Whether play should resume the paused reading instead of reading the latest answer.
 * A reading of an older message (picked by clicking it) resumes until a newer answer
 * arrives; `latest` is the latest answer when the reading was opened.
 */
export function resumes(
  reading: { sessionID: string; messageID: string; latest?: string },
  answer: { sessionID: string; messageID: string } | undefined,
) {
  if (!answer) return true
  if (reading.sessionID !== answer.sessionID) return false
  return reading.messageID === answer.messageID || reading.latest === answer.messageID
}

/**
 * Whether a clicked part belongs to the open reading. V2 part ids are indices within
 * their message, so the part id alone matches the same index in other messages.
 */
export function inReading(
  segments: readonly { messageID: string; partID: string }[],
  spot: { messageID: string; partID: string },
) {
  return segments.some((segment) => segment.messageID === spot.messageID && segment.partID === spot.partID)
}

export function answerParts(parts: readonly Part[]) {
  return parts
    .slice(parts.findLastIndex((part) => part.type === "tool") + 1)
    .filter(isAnswerText)
    .map((part) => part.id)
}

export function isAnswerText(part: Part): part is TextPart {
  return part.type === "text" && !part.synthetic && part.text.trim().length > 0
}
