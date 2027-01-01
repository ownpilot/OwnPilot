// Notes, Bookmarks, Contacts, Calendar, Goals, and Memories types

export interface Note {
  id: string;
  title: string;
  content: string;
  contentType: 'markdown' | 'text';
  category?: string;
  tags: string[];
  isPinned: boolean;
  isArchived: boolean;
  color?: string;
  createdAt: string;
  updatedAt: string;
}

// ---- Bookmarks ----

export interface BookmarkItem {
  id: string;
  url: string;
  title: string;
  description?: string;
  favicon?: string;
  tags: string[];
  folder?: string;
  isFavorite: boolean;
  createdAt: string;
  updatedAt: string;
}

// ---- Captures ----

/** A quick thought that waits to be sorted. */
export interface Capture {
  id: string;
  content: string;
  type: 'idea' | 'thought' | 'todo' | 'link' | 'quote' | 'snippet' | 'question' | 'other';
  tags: string[];
  url?: string;
  processed: boolean;
  processedAsType?: CaptureTarget;
  processedAsId?: string;
  createdAt: string;
}

export type CaptureTarget = 'task' | 'note' | 'bookmark' | 'discarded';

// ---- Contacts ----

export interface Contact {
  id: string;
  name: string;
  nickname?: string;
  email?: string;
  phone?: string;
  company?: string;
  jobTitle?: string;
  avatar?: string;
  birthday?: string;
  address?: string;
  notes?: string;
  relationship?: string;
  tags: string[];
  isFavorite: boolean;
  socialLinks?: Record<string, string>;
  customFields?: Record<string, string>;
  lastContactedAt?: string;
  createdAt: string;
  updatedAt: string;
}

// ---- Calendar ----

export interface CalendarEvent {
  id: string;
  title: string;
  description?: string;
  startDate: string;
  endDate?: string;
  startTime?: string;
  endTime?: string;
  location?: string;
  isAllDay: boolean;
  color?: string;
  /** Minutes before the start */
  reminderMinutes?: number;
  /** The name of the calendar, when it comes from a connected one */
  category?: string;
  externalSource?: string;
  createdAt: string;
  updatedAt: string;
}

/** A calendar of another service that is read here. */
export interface CalendarSubscription {
  id: string;
  name: string;
  reminderMinutes?: number;
  events: number;
  lastSync?: string;
  error?: string;
}

// ---- Goals ----

export interface GoalStep {
  id: string;
  goalId: string;
  title: string;
  description?: string;
  status: 'pending' | 'in_progress' | 'completed' | 'blocked';
  orderNum: number;
  dependencies?: string[];
  result?: string;
  createdAt: string;
  completedAt?: string;
}

export interface Goal {
  id: string;
  title: string;
  description?: string;
  status: 'active' | 'paused' | 'completed' | 'abandoned';
  priority: number;
  parentId?: string;
  dueDate?: string;
  progress: number;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  steps?: GoalStep[];
}

// ---- Memories ----

export interface Memory {
  id: string;
  type: 'fact' | 'preference' | 'conversation' | 'event';
  content: string;
  source?: string;
  importance: number;
  createdAt: string;
  updatedAt: string;
  lastAccessedAt?: string;
  metadata?: Record<string, unknown>;
}
