# opencode-read-aloud

**Reads OpenCode's last answer aloud and highlights each word as it is spoken.** Press `ctrl+s` in a session to start. Press it again to pause or resume.

[![OpenCode reading an answer aloud, each word highlighted as it is spoken](assets/demo.gif)](assets/demo.mp4)

The same 20 seconds with sound: [assets/demo.mp4](assets/demo.mp4).

- The sentence being read gets a faint tint and the current word a stronger one. The transcript scrolls to keep the spoken line on screen. Scroll away and it stays where you are, with a "back to reading" button at the bottom; click it, or scroll the line back into view, to follow again.
- Only the answer is read: the text after the last tool call of the latest assistant message. Tables are read row by row ("key: value"; wider tables name each value by its column), and a plain or `text` code block is read line by line when it is a simple list or flow (`-> step`, `1 first`). Code in a language, box-drawing or column-aligned diagrams, tables over 5 columns or 20 rows, and rules are skipped, and so are long IDs like session IDs, commit hashes, UUIDs and timestamps. File paths are read as just their file name, without line numbers.
- **Double-click** or **Option+click** (alt+click) any word of an answer to start reading from that word. This works for older answers too. Double-click avoids a macOS quirk: Option+clicking into a background window hides the app you came from. Cmd+click cannot work, terminals never report Cmd.
- The controls on the prompt row are clickable: the state (green `playing`, amber `paused`; click to switch), slower `-` and faster `+`. "Stop reading aloud" and "Read answer from the start" are in the command palette. On terminals narrower than 80 columns only the state and the speed are shown. The buttons keep their position when the state changes.
- Speed changes keep the pitch and are remembered between sessions. The default is 1.7x.
- Inside Agent View, starting playback pauses a voice call first, including double-click, Option+click and playback controls. Standalone OpenCode is unchanged.
- On macOS the AirPods button and the keyboard's play/pause key pause and resume reading while it is active, instead of starting your music. This needs the Xcode command line tools (`xcode-select --install`), which compile a small helper on first use. Once reading stops, the keys go back to your music app.
- Speech is synthesized a few sentences ahead of playback, so stopping after the first sentence only pays for the first sentence or two.
- Speechify switches between native English and German voices within an answer. English keeps your configured voice; German uses Henrik by default. Detection runs locally, sentence by sentence. Names and short ambiguous text inherit nearby context. This currently detects English and German, not other languages.
- Audio is cached, so replaying an answer or jumping around in it costs nothing after the first read.

## Requirements

- A [Speechify](https://speechify.ai) or [ElevenLabs](https://elevenlabs.io) API key. Both report when each word is spoken, which is what drives the highlighting. When both keys are set, Speechify is used.
- `ffmpeg` on your `PATH` (`brew install ffmpeg`). It handles seeking and speed changes.

| Provider   | Price per 1M characters                  | Free allowance        | Per typical answer (~1,600 characters) |
| ---------- | ---------------------------------------- | --------------------- | -------------------------------------- |
| Speechify  | $10 (Starter), down to $6                | 500k characters/month | about 1.6¢                             |
| ElevenLabs | $50 pay-as-you-go (Flash)                | 10k characters/month  | about 8¢                               |

Set a key with an environment variable or a key file:

```sh
export SPEECHIFY_API_KEY=sk_...
# or
echo sk_... > ~/.local/share/opencode/speechify.key

export ELEVENLABS_API_KEY=sk_...
# or
echo sk_... > ~/.local/share/opencode/elevenlabs.key
```

The voice and model can be changed with the `speechify` and `elevenlabs` [options](#options), or with these environment variables:

- Speechify: `SPEECHIFY_VOICE_ID` (default Dominic, `dominic_32`) and `SPEECHIFY_MODEL_ID` (default `simba-3.2`, English). `GET https://api.speechify.ai/v1/voices` lists the others; `geffen_32` is a female voice made for the same model.
- ElevenLabs: `ELEVENLABS_VOICE_ID` (default George, `JBFqnCBsd6RMkjVDRZzb`) and `ELEVENLABS_MODEL_ID` (default `eleven_flash_v2_5`).

## Install

```sh
opencode plugin opencode-read-aloud -g
```

That installs the package into your global OpenCode config and adds it to `tui.json`. Drop `-g` for the current project only. Restart OpenCode afterwards; plugins load at startup.

### Without npm

```sh
git clone https://github.com/moritzWa/opencode-read-aloud ~/.config/opencode/tui-plugins/read-aloud
```

Then add it to `~/.config/opencode/tui.json`:

```json
{
  "plugin": ["./tui-plugins/read-aloud/index.tsx"]
}
```

OpenCode loads the TypeScript source directly, so there is nothing to build.

## Options

```json
{
  "plugin": [
    [
      "opencode-read-aloud",
      {
        "keybinds": { "speech_toggle": "ctrl+s", "speech_faster": "alt+=", "speech_slower": "alt+-" },
        "speechify": { "voice": "hugh_32" }
      }
    ]
  ]
}
```

| Option      | Default   | Meaning                                                                    |
| ----------- | --------- | -------------------------------------------------------------------------- |
| `keybinds`  | see below | Keys for the commands. `"none"` or `false` unbinds one.                    |
| `placement` | `"right"` | `"right"` puts the controls on the prompt row (`session_prompt_right`). `"footer"` uses a `session_prompt_footer` slot, for OpenCode builds that have one. |
| `highlight` | Theme-derived | Optional hex background colors for `sentence` and `word`, independent of the theme's action text. For a light blue/lavender reading highlight: `{ "sentence": "#e2e2ff", "word": "#adadff" }`. Works in V1 and V2. |
| `speechify` | none | `{ "voice", "model", "german": { "voice", "model" } }`. English uses the configured voice/model. German defaults to `henrik-agent` on `simba-3.0`; override it with `german`. The top-level fields override `SPEECHIFY_VOICE_ID` and `SPEECHIFY_MODEL_ID`. |
| `elevenlabs` | none | `{ "voice", "model" }` for ElevenLabs. Overrides `ELEVENLABS_VOICE_ID` and `ELEVENLABS_MODEL_ID`. |

| Keybind          | Default | Command                            |
| ---------------- | ------- | ---------------------------------- |
| `speech_toggle`  | `ctrl+s` | Read the latest answer, or pause and resume |
| `speech_stop`    | none    | Stop reading                       |
| `speech_restart` | none    | Read the answer from the start     |
| `speech_faster`  | none    | Read faster (+0.1x)                |
| `speech_slower`  | none    | Read slower (-0.1x)                |

All five commands are also in the command palette (`ctrl+p`) under "Speech".

## How it works

- **Finding the text.** The plugin walks the rendered transcript for the markdown view whose content matches each answer part. It reads that view's prose blocks: paragraphs, headings and list items.
- **Building the script.** The prose is turned into a plain-text script, with a map from every script character back to its position in the markdown.
- **Speech.** A local ELD model identifies English and German. Only those two languages are bundled (about 136 KB), not the full multilingual database. Weak sentence guesses inherit their paragraph's language; clear evidence can still switch within a paragraph. Adjacent sentences in the same language share requests, up to 2,000 characters. Language changes always start a new request with an explicit language. Speechify also selects a native voice. Each piece goes to the streaming `with-timestamps` endpoint when playback is within 8 wall-clock seconds of running out, or when a word in it is clicked. Playback starts on the first audio chunk. Stopping cancels pending synthesis; pausing keeps it resumable.
- **Timing.** ElevenLabs times every character; Speechify times every word, and each character takes the start of its word. Each piece's timings are shifted by the MPEG sample duration of the preceding pieces, including encoder padding. This keeps highlights aligned across voice changes.
- **Audio.** Audio is piped through `ffmpeg` (for the seek and the `atempo` speed change) into opentui's audio output.
- **Highlighting.** Every 40 ms the playback position is mapped to a word. That word and its sentence are highlighted by extending the block's `onHighlight`, using two styles registered on the block's syntax style and tinted from the theme's primary colour.
- **Cache.** Audio, timings and durations are cached in `~/.cache/opencode/speech/`. Keys include the provider, voice, model, language, text and synthesis-policy version. Older caches stay on disk but are not reused, so previously mispronounced audio is generated again.

## License

MIT

The bundled language detector is derived from Nito T.M.'s ELD 2.1.1 medium model and is licensed under Apache-2.0. See `detector.LICENSE`. To rebuild its English/German subset after installing development dependencies, run `bun run build:detector`.

## Compare German voices

Run `bun tools/voice-comparison.ts [output-directory]` to generate a local listening page. The default output is `~/Desktop/tts-voice-comparison/index.html`, with audio files beside it. Generation uses your configured Speechify key and incurs normal synthesis charges. Repeated runs reuse cached speech.

The page compares Dominic on Simba 3.0 and 3.5 against Henrik, Benedikt, Frederick and Linus. Each candidate reads the same short German passage, email excerpt and English/German transition. Speed controls and A/B playback work locally. Selecting a favorite saves it in the page, not your plugin settings. The generated page contains no API key and never autoplays.

## OpenCode V2

The existing `opencode-read-aloud/tui` entrypoint supports both V1 and V2.
V2's normal package discovery uses its native `{ id, setup(context) }` contract;
V1 still uses the same `{ id, tui(api, options) }` contract. The separate
`opencode-read-aloud/v2` entrypoint is available for explicit file loading.
Use the same options (including provider, voice, keybinds and `placement`).
The V2 adapter requires `session.composer.right` and `prompt.footer` host slots,
real markdown descendants under `message:<messageID>:part:<contentIndex>`, and
the scrollbox `session:<sessionID>:transcript`. Part IDs are string content
indices, including non-text content. Duplicate answer text is resolved by
message identity rather than by text matching.

Both versions share the exact player, scripts, audio cache, lazy synthesis,
word/sentence highlighting, Option-click/double-click seeking, older-answer
pause/resume selection, speed controls, stall recovery and media-key support.

For double-click-to-read without copying text on selection, set
`"terminal": { "copy": "manual" }` in V2's `cli.json`. Drag selection and
explicit copy shortcuts still work. The plugin clears only the selection
consumed by a speech gesture; an ordinary drag does not start reading.

Compiled V2 clients require the host's [shared-runtime fix](https://github.com/moritzWa/opencode/commit/50aa00b881281b4cfc7048e84d3ddef4a9370099)
(migration integration `8806e2cdf3`). It keeps Solid owners and OpenTUI runtime
identity shared across local wrappers and npm entrypoints. Physical dependency
versions need not match when the host supplies its canonical runtime.

On first use V2 seeds missing preferences such as `speech_speed` from the
copied V1 `$XDG_STATE_HOME/opencode/kv.json` (or `~/.local/state/opencode/kv.json`).
Set `legacyKV` to an object or `legacyKVPath` to a seed file to migrate an
isolated candidate explicitly. Existing V2 preferences win. The adapter writes
only to V2 plugin storage; the seed file stays read-only.
# Native Markdown compatibility

OpenTUI 0.9's native Markdown renderer uses public block discovery and a frame-color
overlay for speech highlighting. It does not replace Markdown text or inline
hooks. Older OpenTUI versions keep their existing highlighting path.

`validation/native-view.test.ts` exercises the native path against OpenTUI 0.9:
prose, plain fences, tables, Unicode, streamed replacement, duplicate answers,
double-click offsets, lavender colors, and unchanged character frames. These tests
do not synthesize speech or play audio. Run them with the candidate OpenTUI
dependencies; the regular test suite retains coverage for the older renderer.
