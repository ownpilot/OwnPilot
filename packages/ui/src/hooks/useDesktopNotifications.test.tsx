// @vitest-environment happy-dom
/**
 * useDesktopNotifications tests — permission/toggle gating of notify().
 *
 * Production mounts two instances: RealtimeBridge (calls notify) and the
 * Settings > System tab (requests permission / toggles). Changes made through
 * one instance must take effect in the other without a reload.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useDesktopNotifications } from './useDesktopNotifications';
import { STORAGE_KEYS } from '../constants/storage-keys';

class FakeNotification {
  static permission: NotificationPermission = 'default';
  static requestPermission = vi.fn(async () => {
    FakeNotification.permission = 'granted';
    return 'granted' as NotificationPermission;
  });
  static shown: string[] = [];
  onclick: (() => void) | null = null;
  constructor(public title: string) {
    FakeNotification.shown.push(title);
  }
  close() {}
}

type Api = ReturnType<typeof useDesktopNotifications>;

function renderBridgeAndSettings() {
  const bridge = { current: null as unknown as Api };
  const settings = { current: null as unknown as Api };
  const container = document.createElement('div');
  let root: Root;
  function Bridge() {
    bridge.current = useDesktopNotifications();
    return null;
  }
  function Settings() {
    settings.current = useDesktopNotifications();
    return null;
  }
  act(() => {
    root = createRoot(container);
    root.render(createElement('div', null, createElement(Bridge), createElement(Settings)));
  });
  return { bridge, settings, unmount: () => act(() => root.unmount()) };
}

let hasFocus: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  FakeNotification.shown = [];
  FakeNotification.permission = 'default';
  vi.stubGlobal('Notification', FakeNotification);
  localStorage.clear();
  hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useDesktopNotifications', () => {
  it('notifies when enabled and granted while the tab is unfocused', () => {
    FakeNotification.permission = 'granted';
    localStorage.setItem(STORAGE_KEYS.DESKTOP_NOTIFICATIONS, 'true');
    const { bridge, unmount } = renderBridgeAndSettings();

    act(() => bridge.current.notify('hello'));

    expect(FakeNotification.shown).toEqual(['hello']);
    unmount();
  });

  it('does not notify while the tab is focused', () => {
    FakeNotification.permission = 'granted';
    localStorage.setItem(STORAGE_KEYS.DESKTOP_NOTIFICATIONS, 'true');
    hasFocus.mockReturnValue(true);
    const { bridge, unmount } = renderBridgeAndSettings();

    act(() => bridge.current.notify('hello'));

    expect(FakeNotification.shown).toEqual([]);
    unmount();
  });

  it('enabling from another instance (Settings) takes effect without a reload', async () => {
    const { bridge, settings, unmount } = renderBridgeAndSettings();

    await act(async () => {
      await settings.current.requestPermission();
    });
    act(() => bridge.current.notify('incoming'));

    expect(settings.current.enabled).toBe(true);
    expect(FakeNotification.shown).toEqual(['incoming']);
    unmount();
  });

  it('disabling from another instance (Settings) stops notifications', () => {
    FakeNotification.permission = 'granted';
    localStorage.setItem(STORAGE_KEYS.DESKTOP_NOTIFICATIONS, 'true');
    const { bridge, settings, unmount } = renderBridgeAndSettings();

    act(() => settings.current.setEnabled(false));
    act(() => bridge.current.notify('after disable'));

    expect(FakeNotification.shown).toEqual([]);
    unmount();
  });

  it('respects a permission revoked after mount', () => {
    FakeNotification.permission = 'granted';
    localStorage.setItem(STORAGE_KEYS.DESKTOP_NOTIFICATIONS, 'true');
    const { bridge, unmount } = renderBridgeAndSettings();

    FakeNotification.permission = 'denied';
    act(() => bridge.current.notify('x'));

    expect(FakeNotification.shown).toEqual([]);
    unmount();
  });
});
