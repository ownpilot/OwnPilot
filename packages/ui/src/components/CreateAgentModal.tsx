/**
 * Create Agent Modal
 *
 * Multi-step modal for creating a new AI agent with name, model, and tool selection.
 * Shell + step content live in MultiStepModal / AgentFormSteps (shared with
 * EditAgentModal).
 */

import { useState, useEffect } from 'react';
import { agentsApi } from '../api';
import type { Agent, ModelInfo } from '../types';
import { MultiStepModal } from './MultiStepModal';
import {
  AgentConfigFields,
  DEFAULT_AGENT_PARAMETERS,
  areAgentParametersValid,
} from './AgentConfigFields';
import { useAgentFormData, AgentInfoStep, AgentModelStep, AgentToolsStep } from './AgentFormSteps';

interface CreateAgentModalProps {
  onClose: () => void;
  onCreated: (agent: Agent) => void;
}

const STEPS = ['info', 'model', 'tools'] as const;
type Step = (typeof STEPS)[number];

export function CreateAgentModal({ onClose, onCreated }: CreateAgentModalProps) {
  const [name, setName] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('You are a helpful AI assistant.');
  const [selectedModel, setSelectedModel] = useState<ModelInfo | null>(null);
  const [selectedTools, setSelectedTools] = useState<string[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>('info');
  const [parameters, setParameters] = useState(DEFAULT_AGENT_PARAMETERS);
  const valid = areAgentParametersValid(parameters);

  const { models, configuredProviders, modelsByProvider, tools, isLoading } = useAgentFormData();

  useEffect(() => {
    const recommended = models.find(
      (model) => model.recommended && configuredProviders.includes(model.provider)
    );
    if (recommended) setSelectedModel((current) => current ?? recommended);
  }, [models, configuredProviders]);

  const handleSubmit = async () => {
    if (!name.trim() || !systemPrompt.trim() || !selectedModel || !valid) return;

    setError(null);
    setIsSubmitting(true);

    try {
      const created = await agentsApi.create({
        name: name.trim(),
        systemPrompt: systemPrompt.trim(),
        provider: selectedModel.provider,
        model: selectedModel.id,
        tools: selectedTools,
        ...parameters,
      });

      onCreated(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'An error occurred');
    } finally {
      setIsSubmitting(false);
    }
  };

  const toggleTool = (toolName: string) => {
    setSelectedTools((prev) =>
      prev.includes(toolName) ? prev.filter((t) => t !== toolName) : [...prev, toolName]
    );
  };

  return (
    <MultiStepModal
      title="Create Chat Profile"
      steps={STEPS}
      step={step}
      onStepChange={setStep}
      onClose={onClose}
      isLoading={isLoading}
      error={error}
      submitLabel="Create Profile"
      submittingLabel="Creating..."
      isSubmitting={isSubmitting}
      canSubmit={Boolean(name.trim() && systemPrompt.trim() && selectedModel && valid)}
      canAdvance={step !== 'info' || Boolean(name.trim() && systemPrompt.trim() && valid)}
      onSubmit={handleSubmit}
    >
      {step === 'info' ? (
        <>
          <AgentInfoStep
            name={name}
            onNameChange={setName}
            systemPrompt={systemPrompt}
            onSystemPromptChange={setSystemPrompt}
          />
          <details className="mt-4 rounded-lg border border-border p-3 dark:border-dark-border">
            <summary className="cursor-pointer text-sm text-text-secondary dark:text-dark-text-secondary">
              Advanced response settings
            </summary>
            <div className="mt-3">
              <AgentConfigFields value={parameters} onChange={setParameters} />
            </div>
          </details>
        </>
      ) : step === 'model' ? (
        <AgentModelStep
          modelsByProvider={modelsByProvider}
          configuredProviders={configuredProviders}
          selectedModel={selectedModel}
          onSelect={setSelectedModel}
        />
      ) : (
        <AgentToolsStep tools={tools} selectedTools={selectedTools} onToggle={toggleTool} />
      )}
    </MultiStepModal>
  );
}
