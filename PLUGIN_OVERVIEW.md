Voice dictation works with any BB agent provider, even through a text-only proxy. Use the microphone in BB as usual. OpenRouter transcribes your message, and the text appears in your draft.

## What you can configure

- **Thread titles.** Choose the model that names your conversations.
- **Commit messages.** Choose the model BB uses to draft a message when you commit.
- **Voice input.** Choose the transcription model for the microphone in the BB composer.

Each task has its own model. For titles and commit messages, you can also set the reasoning effort on models that support it.

## Try a model and switch it on

1. Open **Settings → Plugins → OpenRouter titles, commits, voice** and save your [OpenRouter API key](https://openrouter.ai/keys).
2. Select a model and run **Test it right here**. For voice, try the sample clip or speak into your microphone. The results show the output, response time, and cost when OpenRouter reports it.
3. Click **Use this model** to save your choice, then **Set the plugin in BB AI Services** to use OpenRouter for that task. You can change the assignment in **Settings → AI services**.

## Requirements, billing, and data

Requires BB 0.50.1 or later and Plugin SDK 0.6.157 or later. BB stores your key as a server-side secret. Prompts and recordings go to OpenRouter and the provider serving your model. Usage, including test runs, is billed to your key at the selected model's rates.
