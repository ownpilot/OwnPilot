/** Asks a language model. */

import { useEffect, useState } from 'react';
import { Brain, Plus } from '../../icons';
import { providersApi } from '../../../api';
import { silentCatch } from '../../../utils/ignore-error';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import {
  COLORS,
  Field,
  INPUT_CLS,
  LINK_BUTTON_CLS,
  NumberField,
  RemoveButton,
  SelectField,
  TextField,
} from '../panel-fields';
import type { LlmNodeData } from '../LlmNode';

type ContextMessage = NonNullable<LlmNodeData['conversationMessages']>[number];

interface Provider {
  id: string;
  name: string;
  isConfigured: boolean;
}

const FORMATS = [
  { value: 'text', label: 'Text (default)' },
  { value: 'json', label: 'JSON (auto-parsed)' },
] as const;

function hasConfiguredFlag(provider: object): provider is { isConfigured: boolean } {
  return 'isConfigured' in provider && typeof provider.isConfigured === 'boolean';
}

/** 'default' leaves the choice to the server; the panel shows it as not chosen yet. */
function chosen(value: string | undefined): string {
  return value && value !== 'default' ? value : '';
}

export function LlmConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<LlmNodeData>(props);
  const { userMessage = '', apiKey, baseUrl, conversationMessages: messages = [] } = data;
  const provider = chosen(data.provider);
  const model = chosen(data.model);

  const [providers, setProviders] = useState<Provider[]>([]);
  const [models, setModels] = useState<Array<{ id: string; name: string }>>([]);
  const [showAdvanced, setShowAdvanced] = useState(!!apiKey || !!baseUrl);

  const configured = providers.filter((p) => p.isConfigured);
  const needsKey = providers.length > 0 && !configured.some((p) => p.id === provider);
  const pickProvider = (id: string) => set({ provider: id, model: '' });

  useEffect(() => {
    let cancelled = false;
    providersApi
      .list()
      .then((resp) => {
        if (cancelled) return;
        setProviders(
          resp.providers
            .filter((p) => p.id)
            .map((p) => ({
              id: p.id,
              name: p.name ?? p.id,
              isConfigured: hasConfiguredFlag(p) && p.isConfigured,
            }))
        );
      })
      .catch(silentCatch('llmConfig.providers'));
    return () => {
      cancelled = true;
    };
  }, []);

  // Load the models of the provider; without a choice yet, take the first one.
  useEffect(() => {
    setModels([]);
    if (!provider) return;
    let cancelled = false;
    providersApi
      .models(provider)
      .then((resp) => {
        if (cancelled) return;
        const list = resp.models ?? [];
        setModels(list);
        if (!model && list[0]) set({ model: list[0].id });
      })
      .catch(silentCatch('llmConfig.models'));
    return () => {
      cancelled = true;
    };
  }, [provider]);

  useEffect(() => {
    if (!provider && configured[0]) set({ provider: configured[0].id });
  }, [configured.length]);

  useEffect(() => {
    if (needsKey && !apiKey) setShowAdvanced(true);
  }, [needsKey]);

  const setMessages = (next: ContextMessage[]) =>
    set({ conversationMessages: next.length > 0 ? next : undefined });
  const editMessage = (index: number, part: Partial<ContextMessage>) =>
    setMessages(messages.map((message, i) => (i === index ? { ...message, ...part } : message)));

  return (
    <NodePanel
      {...props}
      title="LLM"
      icon={Brain}
      color="indigo"
      descriptionPlaceholder={null}
      retry
      onInsert={(template) => set({ userMessage: userMessage + template })}
      resultNote={[provider, model].filter(Boolean).join(' / ')}
      deleteLabel="Delete LLM Node"
    >
      {configured.length > 0 && (
        <Field label="Your AI Providers">
          <div className="flex flex-wrap gap-1">
            {configured.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => pickProvider(p.id)}
                className={`px-2 py-1 text-[10px] rounded border transition-colors flex items-center gap-1 ${
                  provider === p.id
                    ? `${COLORS.indigo.tint} ${COLORS.indigo.border} ${COLORS.indigo.text}`
                    : 'bg-bg-tertiary dark:bg-dark-bg-tertiary border-border dark:border-dark-border text-text-muted dark:text-dark-text-muted hover:text-text-secondary'
                }`}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-success shrink-0" />
                {p.name}
              </button>
            ))}
          </div>
        </Field>
      )}
      {providers.length > 0 && configured.length === 0 && (
        <p className="px-3 py-2 text-xs bg-bg-tertiary dark:bg-dark-bg-tertiary rounded-md text-text-muted dark:text-dark-text-muted">
          No AI providers configured. Add API keys in{' '}
          <span className="font-medium">Settings → AI Providers</span>.
        </p>
      )}

      {providers.length > 0 ? (
        <Field
          label="Provider"
          note={
            needsKey &&
            provider && (
              <span className="block px-2.5 py-1.5 bg-warning/10 text-warning border border-warning/20 rounded-md">
                No API key for <span className="font-medium">{provider}</span>. Configure it in
                Settings → AI Providers, or enter a key below.
              </span>
            )
          }
        >
          <select
            value={provider}
            onChange={(e) => pickProvider(e.target.value)}
            aria-label="Provider"
            className={INPUT_CLS}
          >
            {!provider && <option value="">Select provider...</option>}
            {configured.length > 0 && (
              <optgroup label="Configured">
                {configured.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Other">
              {providers
                .filter((p) => !p.isConfigured)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} (no key)
                  </option>
                ))}
            </optgroup>
          </select>
        </Field>
      ) : (
        <TextField
          label="Provider"
          value={provider}
          onChange={(next) => set({ provider: next })}
          placeholder="openai, anthropic, google..."
        />
      )}
      {models.length > 0 ? (
        <SelectField
          label="Model"
          value={model}
          onChange={(next) => set({ model: next })}
          options={[
            { value: '', label: 'Select model...' },
            // A model the list does not know stays visible and selected.
            ...(model && !models.some((m) => m.id === model)
              ? [{ value: model, label: model }]
              : []),
            ...models.map((m) => ({ value: m.id, label: m.name || m.id })),
          ]}
        />
      ) : (
        <TextField
          label="Model"
          value={model}
          onChange={(next) => set({ model: next })}
          placeholder="gpt-6.2-sol, claude-sonnet-5-6..."
        />
      )}

      <TextField
        label="System Prompt"
        value={data.systemPrompt}
        onChange={(systemPrompt) => set({ systemPrompt: systemPrompt || undefined })}
        placeholder="You are a helpful assistant that..."
        rows={3}
        mono
      />
      <TextField
        label="User Message"
        hint="supports {{nodeId.output}} templates"
        value={userMessage}
        onChange={(next) => set({ userMessage: next })}
        placeholder="Analyze the following data: {{node_2.output}}"
        rows={4}
        mono
        upstreamNodes={props.upstreamNodes}
      />
      <div className="grid grid-cols-2 gap-3">
        <NumberField
          label="Temperature"
          value={data.temperature ?? 0.7}
          onChange={(temperature = 0) => set({ temperature })}
          min={0}
          max={2}
          step={0.1}
        />
        <NumberField
          label="Max Tokens"
          value={data.maxTokens ?? 4096}
          onChange={(maxTokens) => set({ maxTokens })}
          min={1}
          max={128000}
          step={256}
        />
      </div>
      <SelectField
        label="Response Format"
        value={data.responseFormat ?? 'text'}
        onChange={(format) => set({ responseFormat: format === 'text' ? undefined : format })}
        options={FORMATS}
        note="JSON mode instructs the LLM to return valid JSON and auto-parses the output"
      />

      <Field
        label="Conversation Context"
        note="Optional multi-turn context messages inserted before the main User Message"
      >
        <div className="space-y-1.5">
          {messages.map((message, index) => (
            <div key={index} className="flex gap-1.5">
              <select
                value={message.role}
                onChange={(e) =>
                  editMessage(index, { role: e.target.value as ContextMessage['role'] })
                }
                aria-label="Role"
                className="px-1.5 py-1 text-[10px] bg-bg-primary dark:bg-dark-bg-primary border border-border dark:border-dark-border rounded text-text-primary dark:text-dark-text-primary w-20 shrink-0"
              >
                <option value="user">User</option>
                <option value="assistant">Assistant</option>
              </select>
              <input
                type="text"
                value={message.content}
                onChange={(e) => editMessage(index, { content: e.target.value })}
                placeholder="Message content..."
                className={`${INPUT_CLS} flex-1 min-w-0`}
              />
              <RemoveButton
                title="Remove message"
                onClick={() => setMessages(messages.filter((_, i) => i !== index))}
              />
            </div>
          ))}
          <button
            type="button"
            onClick={() => setMessages([...messages, { role: 'user', content: '' }])}
            className={LINK_BUTTON_CLS}
          >
            <Plus className="w-3 h-3" />
            Add Message
          </button>
        </div>
      </Field>

      <button
        type="button"
        onClick={() => setShowAdvanced(!showAdvanced)}
        className="text-[10px] text-text-muted dark:text-dark-text-muted hover:text-text-secondary transition-colors"
      >
        {showAdvanced ? 'Hide' : 'Show'} Advanced (API Key, Base URL)
      </button>
      {showAdvanced && (
        <>
          <TextField
            label="Custom API Key"
            hint="overrides stored key"
            type="password"
            value={apiKey}
            onChange={(key) => set({ apiKey: key || undefined })}
            placeholder="sk-..."
          />
          <TextField
            label="Custom Base URL"
            value={baseUrl}
            onChange={(next) => set({ baseUrl: next || undefined })}
            placeholder="https://api.example.com/v1"
          />
        </>
      )}
    </NodePanel>
  );
}
