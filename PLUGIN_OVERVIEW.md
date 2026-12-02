## Models and reasoning

Save an OpenRouter API key in the plugin settings. Pick separate models for titles, commit messages, and voice transcription. Each text model has its own reasoning setting.

## Test and route requests

Generate sample titles or commit messages, or transcribe a built-in clip or your own microphone recording. Diagnostics show the cost reported by OpenRouter and compare latency with the eight-second text and 70-second voice limits.

Click **Set the plugin in BB AI Services** in the group you want to route through OpenRouter, or choose the service in **Settings → AI services**.

## Requirements

Requires BB 0.50.1 or later, Plugin SDK 0.6.157 or later, and an [OpenRouter API key](https://openrouter.ai/keys). Prompts and audio are sent to OpenRouter and the serving model provider. Requests are billed to your key.
