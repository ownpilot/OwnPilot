# AI providers

## Connect one

Enter the key under **Settings → API Keys**, or run `ownpilot config set openai-api-key`. Then choose the model under **Settings → AI Models**.

The list of providers and models, with prices and limits, comes from [models.dev](https://models.dev). Sync it in the web interface to get new models.

**Another address or a provider that is not in the list:** add it under **Settings → Providers**. The type says how OwnPilot talks to it: `openai-compatible`, `openai`, `anthropic` or `google`. Most providers are `openai-compatible`.

## A model on your own computer

LM Studio, Ollama, LocalAI, vLLM and others with an OpenAI-compatible API can be added as a local provider; OwnPilot asks them for their models.

- Addresses on your computer or network are refused at first. Set `OWNPILOT_ALLOW_LOCAL_LLM_URL=true`, and for a local embedding model `OWNPILOT_ALLOW_LOCAL_EMBEDDING_URL=true`.
- In a container `localhost` is the container itself. With Docker Desktop your computer is `host.docker.internal`.
- Speech can run locally too: see [Local audio](LOCAL_AUDIO.md).

## Which model does what

**Settings → Model Routing** sets a provider, a model and a fallback for each kind of work:

| Kind            | Used for                                 |
| --------------- | ---------------------------------------- |
| `chat`          | the web chat                             |
| `channel`       | messages from messengers                 |
| `channel_media` | messages with pictures or files          |
| `pulse`         | work without you: Pulse, souls, triggers |

What is not set there uses the default model.

## Costs

**Costs** shows what was spent, per provider and model, with images and speech. A budget there warns you or stops further calls. Coding CLIs such as Claude Code run with their own account.

## Speech and images

They are set in the Config Center. Speech: OpenAI, ElevenLabs, or Whisper and Piper on your computer. Images: OpenAI or a compatible API, Stability AI, fal.ai and Replicate.
