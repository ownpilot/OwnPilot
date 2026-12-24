/**
 * Edit Agent Modal
 *
 * Multi-step modal for editing an existing AI agent's name, model, tools, and config.
 * Shell + shared step content live in MultiStepModal / AgentFormSteps (shared
 * with CreateAgentModal); only the config step is specific to editing.
 */

import { useState, useEffect } from 'react';
import { agentsApi } from '../api';
import type { Agent, ModelInfo, AgentDetail } from '../types';
import { MultiStepModal } from './MultiStepModal';
import {
  AgentConfigFields,
  DEFAULT_AGENT_PARAMETERS,
  areAgentParametersValid,
} from './AgentConfigFields';
import { useAgentFormData, AgentInfoStep, AgentModelStep, AgentToolsStep } from './AgentFormSteps';

interface EditAgentModalProps {
  agentId: string;
  onClose: () => void;
  onUpdated: (agent: Agent) => void;
}

const STEPS = ['info', 'model', 'tools', 'config'] as const;
type Step = (typeof STEPS)[number];

export function EditAgentModal({ agentId, onClose, onUpdated }: EditAgentModalProps) {
  const [agentDetail, setAgentDetail] = useState<AgentDetail | null>(null);
  const [name, setName] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [selectedModel, setSelectedModel] = useState<ModelInfo | null>(null);
  const [selectedTools, setSelectedTools] = useState<string[]>([]);
  const [parameters, setParameters] = useState(DEFAULT_AGENT_PARAMETERS);
  const [isLoadingAgent, setIsLoadingAgent] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>('info');

  const { models, configuredProviders, modelsByProvider, tools, isLoading } = useAgentFormData();

  useEffect(() => {
    const fetchAgentDetail = async () => {
      try {
        const agent = await agentsApi.get(agentId);
        setAgentDetail(agent);
        setName(agent.name);
        setSystemPrompt(agent.systemPrompt || '');
        setSelectedTools(agent.tools || []);
        setParameters({
          maxTokens: agent.config?.maxTokens ?? DEFAULT_AGENT_PARAMETERS.maxTokens,
          temperature: agent.config?.temperature ?? DEFAULT_AGENT_PARAMETERS.temperature,
          maxTurns: agent.config?.maxTurns ?? DEFAULT_AGENT_PARAMETERS.maxTurns,
          maxToolCalls: agent.config?.maxToolCalls ?? DEFAULT_AGENT_PARAMETERS.maxToolCalls,
        });
      } catch {
        setError('Failed to load agent details');
      } finally {
        setIsLoadingAgent(false);
      }
    };
    void fetchAgentDetail();
  }, [agentId]);

  // Set selected model once both agent detail and models are loaded
  useEffect(() => {
    if (agentDetail && models.length > 0) {
      const currentModel = models.find(
        (m) => m.provider === agentDetail.provider && m.id === agentDetail.model
      );
      if (currentModel) {
        setSelectedModel(currentModel);
      }
    }
  }, [agentDetail, models]);

  const handleSubmit = async () => {
    if (!name.trim() || !systemPrompt.trim() || !areAgentParametersValid(parameters)) return;

    setError(null);
    setIsSubmitting(true);

    try {
      const updated = await agentsApi.update(agentId, {
        name,
        systemPrompt,
        provider: selectedModel?.provider,
        model: selectedModel?.id,
        tools: selectedTools,
        ...parameters,
      });

      onUpdated(updated);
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
      title="Edit Chat Profile"
      steps={STEPS}
      step={step}
      onStepChange={setStep}
      onClose={onClose}
      isLoading={isLoading || isLoadingAgent}
      error={error}
      submitLabel="Save Changes"
      submittingLabel="Saving..."
      isSubmitting={isSubmitting}
      canSubmit={Boolean(name.trim() && systemPrompt.trim() && areAgentParametersValid(parameters))}
      canAdvance={!(step === 'info' && !name.trim())}
      onSubmit={handleSubmit}
    >
      {step === 'info' ? (
        <AgentInfoStep
          name={name}
          onNameChange={setName}
          systemPrompt={systemPrompt}
          onSystemPromptChange={setSystemPrompt}
        />
      ) : step === 'model' ? (
        <AgentModelStep
          modelsByProvider={modelsByProvider}
          configuredProviders={configuredProviders}
          selectedModel={selectedModel}
          onSelect={setSelectedModel}
        />
      ) : step === 'tools' ? (
        <AgentToolsStep tools={tools} selectedTools={selectedTools} onToggle={toggleTool} />
      ) : (
        <AgentConfigFields value={parameters} onChange={setParameters} />
      )}
    </MultiStepModal>
  );
}
