# OpenRouter titles, commits, voice

Generate BB thread titles and commit messages, or transcribe voice input, through OpenRouter using your own API key. Requires BB 0.50.1 and Plugin SDK 0.6.157 or later.

Install from GitHub with `bb plugin install https://github.com/v-karbovnichy/bb-plugin-openrouter-ai-services.git`.

1. Open **Settings → Plugins → OpenRouter titles, commits, voice** and save an [OpenRouter API key](https://openrouter.ai/keys).
   **Key usage** shows the key’s OpenRouter credit spend for today, the week since Monday, the current month (all UTC), and all time. Open **OpenRouter Activity** to open the saved key’s page on OpenRouter. The label under the key field comes from OpenRouter.
2. Under each service, filter the catalog, select a model, and choose a supported reasoning effort for text services. Click **Use this model** to save. The filter only narrows the list. Existing selections are preserved when the catalog is unavailable.
3. Use **Test it right here** to generate sample titles or commit messages, or transcribe a built-in clip or microphone recording. Run a test once, five times, or ten times. Each diagnostic request times out after 30 seconds for text or 100 seconds for voice. The series lists each response or error and counts timeouts at their limit in the latency statistics. Diagnostics compare latency with the 8-second text or 70-second voice limit. Cost comes from OpenRouter. If some attempts have no reported cost, the result shows the known subtotal and its coverage.
4. Click **Set the plugin in BB AI Services** in each group you want to route through OpenRouter. You can also select **OpenRouter (Titles)**, **OpenRouter (Commit messages)**, and **OpenRouter (Voice transcription)** in **Settings → AI services**. BB lists both text services for titles and commits. Choose the service named for the task.

BB stores the key as a server-side secret. Prompts and audio go to OpenRouter and the serving provider, and requests are billed to your API key. When you start dictating in the BB composer, up to 1,000 characters of draft text before the cursor are sent with the audio as an optional transcription prompt.

## Development

Transcription rates come from the OpenRouter model catalog. To add a billing unit, compare the model page’s headline rate with the API’s `pricing.prompt` (and `completion` for token pricing), then update [transcription-pricing-units.json](transcription-pricing-units.json) before building the next release. Models without a verified unit remain selectable.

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
