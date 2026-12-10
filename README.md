# OpenRouter AI Services

Generate BB thread titles and commit messages, or transcribe voice input, through OpenRouter using your own API key. Requires BB 0.50.1 and Plugin SDK 0.6.157 or later.

Install from the **AI Projects** marketplace with `bb plugin install openrouter-ai-services@aip`.

1. Open **Settings → Plugins → OpenRouter AI Services** and save an [OpenRouter API key](https://openrouter.ai/keys).
2. **Configuration** shows the saved model IDs for thread titles, commit messages, and voice transcription, plus the reasoning effort for each text service. Edit these fields directly, or use the catalog and test controls under each service to try a selection before clicking **Use this model**. Upgrading from KV storage preserves the saved selections.
3. Use **Test it right here** to generate sample titles or commit messages, or transcribe a built-in clip or microphone recording. Run a test once, five times, or ten times. Each diagnostic request times out after 30 seconds for text or 100 seconds for voice. The series lists each response or error and counts timeouts at their limit in the latency statistics. Diagnostics compare latency with the 8-second text or 70-second voice limit. Cost comes from OpenRouter. If some attempts have no reported cost, the result shows the known subtotal and its coverage.
4. Click **Set the plugin in BB AI Services** in each group you want to route through OpenRouter. You can also select **OpenRouter (Titles)**, **OpenRouter (Commit messages)**, and **OpenRouter (Voice transcription)** in **Settings → AI services**. BB lists both text services for titles and commits. Choose the service named for the task.

If you used `openrouter-helpers`, install the new plugin alongside it, re-enter your API key, copy your model and reasoning selections, and select the new services before disabling the old plugin. BB stores settings and secrets per plugin ID.

If voice input was previously assigned to **OpenRouter (Titles & voice)**, select **OpenRouter (Voice transcription)**. The saved transcription model carries over.

BB stores the key as a server-side secret. Prompts and audio go to OpenRouter and the serving provider, and requests are billed to your API key. A transcription hint, when present, is sent to OpenAI or Groq for vocabulary context.

## Development

From this directory:

```sh
bb plugin types
npm install
npm run typecheck
npm test
bb plugin build
```

Install the local build on the intended BB instance with `bb plugin install .`. To switch back to another service, change the relevant tasks in **Settings → AI services**. Disable the plugin to remove it from automatic selection.

## License

MIT. See [UPSTREAM.md](UPSTREAM.md) for the original source.
