<h1 align="center">Engram for Obsidian</h1>

<p align="center">
  A chat sidebar for Obsidian that remembers things about you, finds notes by meaning, and only touches the folders you allow.
</p>

<p align="center">
  <img alt="Downloads" src="https://img.shields.io/badge/downloads-2K%2B-brightgreen?logo=obsidian&logoColor=white" />
  <img alt="Version" src="https://img.shields.io/github/v/release/PixelAnay/Engram?color=7c3aed" />
  <img alt="Obsidian" src="https://img.shields.io/badge/Obsidian-1.7.2%2B-483699?logo=obsidian&logoColor=white" />
  <img alt="Desktop and mobile" src="https://img.shields.io/badge/platform-desktop%20%7C%20mobile-blue" />
  <img alt="License" src="https://img.shields.io/badge/license-MIT-green" />
</p>

<p align="center">
  <img src="assets/screenshot.png" alt="Engram chat sidebar" width="420" />
</p>

## What it does

- Keeps a memory of facts about you and brings it into every chat.
- Finds notes by meaning, so a question about "times I felt disconnected" can surface a journal entry that never uses those words.
- Reads, creates, edits, moves and deletes notes for you, inside the permission you pick.
- Works with a model on your own computer or with a cloud provider.
- Takes images and PDFs. PDFs are rendered on your machine.

## Install

**From Obsidian (easiest)**
1. Open Settings, then Community plugins, then Browse.
2. Search for Engram Chat, install it, and enable it.

Plugin page: <https://community.obsidian.md/plugins/engram-chat>

**With BRAT**
1. Install BRAT from Obsidian's community plugins.
2. In BRAT, choose Add Beta plugin and paste `https://github.com/PixelAnay/Engram`.
3. Enable Engram Chat.

**By hand**
1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/PixelAnay/Engram/releases).
2. Put them in `<your vault>/.obsidian/plugins/engram-chat/`.
3. Reload Obsidian and enable Engram Chat.

## Connect a model

Open Settings, then Engram, then AI Provider.

- **Local model:** choose Local AI server and enter its address. Usual ones: Ollama `http://localhost:11434/v1`, LM Studio `http://localhost:1234/v1`, llama.cpp `http://localhost:8080`. Unsloth and other servers work the same way. A key is optional.
- **Cloud provider:** choose OpenAI, Claude, Gemini, OpenRouter, DeepSeek, Mistral or xAI, then paste your API key.
- **A service that is not listed:** choose Custom cloud API, enter its address (usually ending in `/v1`), pick OpenAI-compatible or Anthropic, and paste its key.

Once Engram can reach the server, the Model field fills with the models it offers. Click the field to pick one, type to filter, or type an ID yourself. The refresh button reloads the list.

If you have no model yet, the easiest start is [Ollama](https://ollama.com): run `ollama pull llama3`, then choose Local AI server.

## Search notes by meaning

This part is optional. Under Semantic Search, pick an embedding provider (Ollama, OpenAI, or any server with an OpenAI-style `/v1/embeddings` endpoint). For Ollama, run `ollama pull nomic-embed-text` first. Then click Index Vault, and run it again after adding many notes.

Notes the AI used show up as links under your message.

## Memory

Memory is a Markdown file in the plugin folder, next to your chat history. It is not part of your vault, so it stays out of the file explorer and the AI's note tools cannot reach it.

- Type `/memory` and Engram suggests facts from the chat. You tick the ones to keep.
- You can also just tell the AI to remember something.
- Open it from Settings, the book icon in the chat header, or `/forget`. You can edit or delete any line.
- The file is never trimmed. The Max memory tokens setting (4,000 by default) only limits how much is sent with each message.
- Nothing is saved automatically.

Updating from an older version copies your old memory file into the plugin folder once. The original in your vault is left alone, and you can delete it.

## Commands

Type these in the chat box:

| Command | What it does |
|---|---|
| `/memory` | Suggest facts from this chat to save |
| `/forget` | Open your memory to review, edit or delete |
| `/persona` | Switch persona |
| `/export` | Save this chat as a note |
| `/clear` | Clear the current chat |
| `/scope` | Show which folders the AI can access |

Type `@` to link a note in your message. From the command palette you get Open Engram sidebar, Re-index vault and Open memory.

## Safety

- **Scope:** allow only some folders, or block some, under Vault Access. Blocked notes are never indexed, searched or sent.
- **Permission:** the badge in the chat footer switches between Read (search and read), Append (add text to the end of notes) and Full edit (create, edit, move, delete).
- **Confirmation and undo:** destructive actions ask first, and the undo panel reverts the AI's edits.
- **Prompt injection:** note text is wrapped in markers and the model is told to treat it as data, which lowers the risk of instructions hidden in a note.

## Privacy

With a local model and local embeddings, nothing leaves your machine. With a cloud provider, that provider receives your chat, your memory and the notes used for the answer.

Settings and API keys are stored in `.obsidian/plugins/engram-chat/data.json`. Do not commit your `.obsidian` folder to a public repository.

## Troubleshooting

**Chat says 404.** The Base URL is usually missing `/v1`. The model list can load without it, but chat cannot.

**Replies arrive all at once.** Some servers block streaming from Obsidian. Engram falls back to a normal request and shows "no streaming" in the status line. Chat still works.

**The AI ignores my notes.** Check that indexing finished and that your embedding server is running while you chat. Note links under your message mean notes were sent.

**The index is gone after a restart.** Changing the embedding model, provider or URL clears it on purpose. Index again.

**"The model returned an empty reply".** Try another model or a simpler question. For a local model, check that it is fully loaded and has enough VRAM.

## Development

```bash
git clone https://github.com/PixelAnay/Engram.git
cd Engram
npm install
npm test           # run the tests
npm run build      # type-check and bundle to main.js
```

To copy a build into a test vault, set `OBSIDIAN_VAULT_PATH` and run `npm run deploy`.

## License

[MIT](LICENSE) by PixelAnay
