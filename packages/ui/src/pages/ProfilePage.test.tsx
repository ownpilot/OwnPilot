// @vitest-environment happy-dom

/**
 * ProfilePage smoke test + Advanced-save category regression (round 120, F1204).
 *
 * POST /profile/data now rejects category names the profile never reads back
 * (gateway routes/profile.ts VALID_CATEGORIES). The Advanced tab used to write
 * hobbies / skills / short-term goals under `lifestyle` / `work` / `goals`,
 * which the profile builder (core memory/personal.ts) ignores — saved, then
 * never shown. The categories it reads are `hobbies`, `skills`, `goals_short`.
 */

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { ProfilePage } from './ProfilePage';
import type { ProfileData } from '../api';

const mockGet = vi.fn();
const mockSetData = vi.fn();
const mockMemoriesList = vi.fn();
const toastSuccess = vi.fn();
const toastError = vi.fn();

vi.mock('../api', async (importOriginal) => {
  const orig = await importOriginal<Record<string, unknown>>();
  return {
    ...orig,
    profileApi: {
      ...(orig.profileApi as Record<string, unknown>),
      get: (...a: unknown[]) => mockGet(...a),
      setData: (...a: unknown[]) => mockSetData(...a),
    },
  };
});
vi.mock('../api/endpoints/personal-data', async (importOriginal) => {
  const orig = await importOriginal<Record<string, unknown>>();
  return {
    ...orig,
    memoriesApi: {
      ...(orig.memoriesApi as Record<string, unknown>),
      list: (...a: unknown[]) => mockMemoriesList(...a),
    },
  };
});
vi.mock('../components/ToastProvider', () => ({
  useToast: () => ({ success: toastSuccess, error: toastError }),
}));
vi.mock('../hooks/useSkipHome', () => ({
  useSkipHome: () => ({ skipHome: false, onSkipHomeChange: vi.fn() }),
}));
vi.mock('./profile/InferredFactsPanel', () => ({ InferredFactsPanel: () => null }));
vi.mock('./MemoriesTab', () => ({ MemoriesTab: () => null }));
vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

const profile: ProfileData = {
  userId: 'default',
  identity: { name: 'Ada' },
  location: {},
  lifestyle: { hobbies: ['chess'] },
  communication: { preferredStyle: 'casual', verbosity: 'concise' },
  work: { occupation: 'Engineer', skills: ['typescript'] },
  preferences: {},
  goals: { shortTerm: ['ship v1'] },
  meta: { completeness: 40, totalEntries: 6 },
};

function button(container: HTMLElement, label: string): HTMLButtonElement {
  const el = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(label)
  );
  if (!el) throw new Error(`button "${label}" not found`);
  return el as HTMLButtonElement;
}

async function click(el: HTMLElement): Promise<void> {
  await act(async () => {
    el.click();
  });
  await flushAsyncUpdates();
}

describe('ProfilePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGet.mockResolvedValue(profile);
    mockMemoriesList.mockResolvedValue({ memories: [], total: 0 });
    mockSetData.mockResolvedValue({});
  });
  afterEach(cleanup);

  it('mounts, loads the profile and memories, and renders the tabs', async () => {
    const container = render(<ProfilePage />);
    await flushAsyncUpdates();

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockMemoriesList).toHaveBeenCalledTimes(1);
    expect(hasText(container, 'Advanced')).toBe(true);
  });

  it('saves Advanced hobbies / skills / short goals under the categories the profile reads (F1204)', async () => {
    const container = render(<ProfilePage />);
    await flushAsyncUpdates();
    await click(button(container, 'Advanced'));
    await click(button(container, 'Save Changes'));

    const categories = mockSetData.mock.calls.map((c) => c[0]);
    expect(mockSetData).toHaveBeenCalledWith('hobbies', 'hobby_chess', 'chess');
    expect(mockSetData).toHaveBeenCalledWith('skills', 'skill_typescript', 'typescript');
    expect(mockSetData).toHaveBeenCalledWith('goals_short', 'short_ship v1', 'ship v1');
    expect(categories).not.toContain('lifestyle');
    expect(categories).not.toContain('work');
    expect(categories).not.toContain('goals');
    expect(toastSuccess).toHaveBeenCalledWith('Advanced settings saved');
  });

  it('survives a failing profile load', async () => {
    mockGet.mockRejectedValue(new Error('down'));
    const container = render(<ProfilePage />);
    await flushAsyncUpdates();

    expect(container.textContent).toContain('down');
  });
});
