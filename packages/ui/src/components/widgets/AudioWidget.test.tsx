// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { AudioWidget } from './AudioWidget';

function mount(element: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  act(() => {
    createRoot(container).render(element);
  });
  return container;
}

const remoteLoadButtons = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('button')).filter((b) =>
    b.textContent?.includes('Load remote')
  );

/** Mounts and opts in to every remote source (remote media is click-to-load). */
function render(element: React.ReactElement) {
  const container = mount(element);
  for (const button of remoteLoadButtons(container)) {
    act(() => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  }
  return container;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('AudioWidget', () => {
  it('renders a single audio item from object with src', () => {
    const container = render(
      <AudioWidget data={{ src: 'https://example.com/audio.mp3', title: 'Podcast' }} />
    );

    const audio = container.querySelector('audio');
    expect(audio).toBeTruthy();
    expect(audio!.getAttribute('src')).toBe('https://example.com/audio.mp3');
    expect(container.textContent).toContain('Podcast');
  });

  it('renders audio with custom controls', () => {
    const container = render(
      <AudioWidget
        data={{
          src: 'https://example.com/audio.mp3',
          controls: true,
          autoplay: false,
          loop: false,
        }}
      />
    );

    const audio = container.querySelector('audio');
    expect(audio).toBeTruthy();
    expect(audio!.controls).toBe(true);
    expect(audio!.autoplay).toBe(false);
    expect(audio!.loop).toBe(false);
  });

  it('blocks unsafe audio URL', () => {
    const container = render(<AudioWidget data={{ src: 'javascript:alert(1)' }} />);

    expect(container.textContent).toContain('Blocked audio URL');
    expect(container.querySelector('audio')).toBeNull();
  });

  it('renders multiple audio items', () => {
    const container = render(
      <AudioWidget
        data={{
          items: [
            { src: 'https://example.com/a.mp3', title: 'Track 1' },
            { src: 'https://example.com/b.mp3', title: 'Track 2' },
          ],
        }}
      />
    );

    const audios = container.querySelectorAll('audio');
    expect(audios.length).toBe(2);
    expect(container.textContent).toContain('Track 1');
    expect(container.textContent).toContain('Track 2');
  });

  it('renders audio from array data directly', () => {
    const container = render(
      <AudioWidget
        data={[
          { src: 'https://example.com/1.mp3' },
          { src: 'https://example.com/2.mp3' },
          { src: 'https://example.com/3.mp3' },
        ]}
      />
    );

    const audios = container.querySelectorAll('audio');
    expect(audios.length).toBe(3);
  });

  it('shows no valid audio warning when items are empty', () => {
    const container = render(<AudioWidget data={{ items: [] }} />);

    expect(container.textContent).toContain('No valid audio files found');
    expect(container.querySelector('audio')).toBeNull();
  });

  it('shows no valid audio warning when data is empty object', () => {
    const container = render(<AudioWidget data={{}} />);

    expect(container.textContent).toContain('No valid audio files found');
  });

  it('shows no valid audio warning when items lack src', () => {
    const container = render(
      <AudioWidget
        data={{
          items: [{ title: 'Missing source' }],
        }}
      />
    );

    expect(container.textContent).toContain('No valid audio files found');
  });

  it('uses title prop when not provided in data', () => {
    const container = render(
      <AudioWidget title="My Podcast" data={{ src: 'https://example.com/episode.mp3' }} />
    );

    expect(container.textContent).toContain('My Podcast');
  });

  it('renders audio item without title', () => {
    const container = render(<AudioWidget data={{ src: 'https://example.com/sound.mp3' }} />);

    const audio = container.querySelector('audio');
    expect(audio).toBeTruthy();
    // No title element should appear
    const titleElements = container.querySelectorAll('.font-medium');
    expect(titleElements.length).toBe(0);
  });

  describe('remote audio is click-to-load', () => {
    it('does not request remote audio until the user clicks load, per item', () => {
      const container = mount(
        <AudioWidget
          data={{ items: [{ src: 'https://a.example/1.mp3' }, { src: '//b.example/2.mp3' }] }}
        />
      );

      expect(container.querySelector('audio')).toBeNull();
      const buttons = remoteLoadButtons(container);
      expect(buttons.map((b) => b.textContent)).toEqual([
        'Load remote audio from a.example',
        'Load remote audio from b.example',
      ]);
      act(() => {
        buttons[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      expect(
        Array.from(container.querySelectorAll('audio')).map((a) => a.getAttribute('src'))
      ).toEqual(['//b.example/2.mp3']);
    });

    it('renders data: audio immediately', () => {
      const container = mount(<AudioWidget data={{ src: 'data:audio/mpeg;base64,AAAA' }} />);
      expect(container.querySelector('audio')!.getAttribute('src')).toBe(
        'data:audio/mpeg;base64,AAAA'
      );
      expect(remoteLoadButtons(container)).toHaveLength(0);
    });
  });
});
