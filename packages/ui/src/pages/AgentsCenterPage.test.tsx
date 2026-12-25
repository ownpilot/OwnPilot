// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentsCenterPage, LegacyAgentRedirect } from './AgentsCenterPage';
import { fromSoul } from './autonomous/types';
import { AgentCard } from './autonomous/components/AgentCard';
import type { AgentSoul } from '../api/endpoints/souls';

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
});

function LocationView() {
  const location = useLocation();
  return <output>{location.pathname + location.search + location.hash}</output>;
}

function mount(path: string, child?: React.ReactNode) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(
      <MemoryRouter initialEntries={[path]}>
        {child ?? (
          <Routes>
            <Route path="autonomous" element={<LegacyAgentRedirect />} />
            <Route path="claws" element={<LegacyAgentRedirect />} />
            <Route path="agents" element={<AgentsCenterPage />}>
              <Route path="*" element={<LocationView />} />
            </Route>
          </Routes>
        )}
      </MemoryRouter>
    );
  });
  return container;
}

describe('Agents workspace', () => {
  it('keeps runtime selection and history when opening a saved Claw link', () => {
    const container = mount('/claws?claw=existing#history');
    expect(container.querySelector('output')?.textContent).toBe(
      '/agents/runners?claw=existing#history'
    );
    expect(container.querySelector('a[aria-current="page"]')?.textContent).toBe('Runners');
    expect(container.querySelectorAll('nav[aria-label="Agents"]')).toHaveLength(1);
  });

  it('opens saved team messages inside the shared workspace', () => {
    const container = mount('/autonomous?tab=messages&agentId=existing');
    expect(container.querySelector('output')?.textContent).toBe(
      '/agents/teams?tab=messages&agentId=existing'
    );
    expect(container.querySelector('a[aria-current="page"]')?.textContent).toBe('Teams');
    const profiles = container.querySelector<HTMLAnchorElement>('a[href="/agents/profiles"]')!;
    act(() => profiles.click());
    expect(container.querySelector('nav[aria-label="Profile types"]')).toBeNull();
    expect(container.querySelector('output')?.textContent).toBe('/agents/profiles');
  });

  it('shows a profile schedule without inventing running state, activity, or cost', () => {
    const soul: AgentSoul = {
      id: 'soul-1',
      createdAt: '2026-10-25T09:00:00Z',
      relationships: { delegates: [], peers: [], channels: [] },
      evolution: {
        version: 1,
        evolutionMode: 'manual',
        coreTraits: [],
        mutableTraits: [],
        learnings: [],
        feedbackLog: [],
      },
      bootSequence: { onStart: [], onHeartbeat: [], onMessage: [] },
      agentId: 'profile-1',
      identity: {
        name: 'Daily brief',
        emoji: 'B',
        role: 'Summarizer',
        personality: '',
        voice: { tone: 'neutral', language: 'en' },
        boundaries: [],
      },
      purpose: { mission: 'Summarize tasks', goals: [], expertise: [], toolPreferences: [] },
      heartbeat: {
        enabled: true,
        selfHealingEnabled: false,
        maxDurationMs: 120000,
        interval: '0 9 * * *',
        checklist: [
          {
            id: 'task-1',
            name: 'Briefing',
            description: 'Summarize tasks',
            schedule: 'every' as const,
            tools: [],
            priority: 'medium' as const,
            stalenessHours: 0,
          },
        ],
      },
      autonomy: {
        level: 1,
        allowedActions: [],
        blockedActions: [],
        requiresApproval: [],
        maxCostPerCycle: 0.5,
        maxCostPerDay: 5,
        maxCostPerMonth: 100,
        pauseOnConsecutiveErrors: 5,
        pauseOnBudgetExceeded: true,
        notifyUserOnPause: true,
      },
      updatedAt: '2026-10-25T09:00:00Z',
    };
    const agent = fromSoul(soul, []);
    const pause = vi.fn();
    const container = mount(
      '/agents/profiles/scheduled',
      <AgentCard agent={agent} onPause={pause} />
    );
    expect(container.textContent).toContain('Scheduled');
    expect(container.textContent).toContain('Cost unavailable');
    expect(container.textContent).not.toContain('Running');
    expect(container.textContent).not.toContain('$0.00');
    expect(agent.lastActiveAt).toBeUndefined();
    const pauseButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Pause'
    )!;
    act(() => pauseButton.click());
    expect(pause).toHaveBeenCalledWith('profile-1');
    expect(fromSoul({ ...soul, heartbeat: { ...soul.heartbeat, enabled: false } }, []).status).toBe(
      'idle'
    );
  });
});
