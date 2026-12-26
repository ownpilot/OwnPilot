import {
  useState,
  useRef,
  useEffect,
  useImperativeHandle,
  forwardRef,
  type KeyboardEvent,
  type FormEvent,
} from 'react';
import { Send, StopCircle, X, FileText, Paperclip } from './icons';
import { ToolPicker, type ResourceAttachment, type ResourceType } from './ToolPicker';
import { VoiceButton } from './VoiceButton';
import type { MessageAttachment } from '../types';

/** A file that goes with the next message */
interface PickedFile {
  file: File;
  data: string; // base64
  isImage: boolean;
  /** For the thumbnail of an image */
  previewUrl?: string;
}

interface ChatInputProps {
  onSend: (message: string, directTools?: string[], files?: MessageAttachment[]) => void;
  onStop?: () => void;
  isLoading?: boolean;
  placeholder?: string;
}

const MAX_FILES = 5;
const MAX_FILE_BYTES = 14 * 1024 * 1024;
/** The gateway accepts a request of 30 MB, and base64 makes files a third larger. */
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

export interface ChatInputHandle {
  setValue: (text: string) => void;
  focus: () => void;
}

// --- Chip color mapping ---

function getChipStyle(type: ResourceType): string {
  switch (type) {
    case 'tool':
      return 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20';
    case 'custom-tool':
      return 'bg-primary/10 text-primary border-primary/20';
    case 'custom-data':
      return 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20';
    case 'builtin-data':
      return 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20';
    case 'skill':
      return 'bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-500/20';
    case 'file':
      return 'bg-orange-500/10 text-orange-600 dark:text-orange-400 border-orange-500/20';
    case 'url':
      return 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/20';
    case 'composio-action':
      return 'bg-yellow-500/10 text-yellow-600 dark:text-yellow-400 border-yellow-500/20';
    case 'mcp-tool':
      return 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border-cyan-500/20';
    case 'artifact':
      return 'bg-pink-500/10 text-pink-600 dark:text-pink-400 border-pink-500/20';
    case 'prompt':
      return 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/20';
  }
}

function getChipLabel(type: ResourceType): string {
  switch (type) {
    case 'tool':
      return 'tool';
    case 'custom-tool':
      return 'custom';
    case 'custom-data':
      return 'data';
    case 'builtin-data':
      return 'built-in';
    case 'skill':
      return 'skill';
    case 'file':
      return 'file';
    case 'url':
      return 'url';
    case 'composio-action':
      return 'app';
    case 'mcp-tool':
      return 'mcp';
    case 'artifact':
      return 'artifact';
    case 'prompt':
      return 'prompt';
  }
}

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** The images that every vision model takes; any other goes as a file. */
const MODEL_IMAGES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    // Without "data:<type>;base64,"
    reader.onload = () => resolve((reader.result as string).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function release({ previewUrl }: PickedFile): void {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
}

function defaultRequest(files: PickedFile[]): string {
  if (files.length === 0) return '';
  if (files.every((file) => file.isImage)) return 'Analyze this image.';
  return files.length === 1 ? 'Summarize this file.' : 'Summarize these files.';
}

// --- Build hidden context block from attachments ---

function buildContextBlock(attachments: ResourceAttachment[]): string {
  // 'prompt' type attachments are prepended to user text, not injected as context
  const contextAtts = attachments.filter((a) => a.type !== 'prompt' && a.toolInstructions);
  if (contextAtts.length === 0) return '';

  const lines: string[] = [
    '',
    '---',
    '[ATTACHED CONTEXT — Follow these tool instructions exactly. Tools listed here are registered directly — call them by their own name. Do NOT wrap them in use_tool or search_tools.]',
    '',
  ];

  for (const att of contextAtts) {
    lines.push(att.toolInstructions);
    lines.push('');
  }

  return lines.join('\n');
}

export const ChatInput = forwardRef<ChatInputHandle, ChatInputProps>(function ChatInput(
  { onSend, onStop, isLoading, placeholder = 'Type a message...' },
  ref
) {
  const [value, setValue] = useState('');
  const [attachments, setAttachments] = useState<ResourceAttachment[]>([]);
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useImperativeHandle(ref, () => ({
    setValue: (text: string) => {
      setValue(text);
      // Focus and trigger resize after value update
      setTimeout(() => textareaRef.current?.focus(), 0);
    },
    focus: () => {
      setTimeout(() => textareaRef.current?.focus(), 0);
    },
  }));

  // Auto-resize textarea
  useEffect(() => {
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.style.height = 'auto';
      textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`;
    }
  }, [value]);

  // Cleanup object URLs on unmount — use ref to access the latest files
  const filesRef = useRef(files);
  filesRef.current = files;
  useEffect(() => {
    return () => {
      for (const picked of filesRef.current) release(picked);
    };
  }, []);

  const handleFileSelect = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const chosen = e.target.files;
    if (!chosen) return;

    const added: PickedFile[] = [];
    let nextError: string | null = null;
    let total = files.reduce((sum, { file }) => sum + file.size, 0);
    for (const file of Array.from(chosen)) {
      if (files.length + added.length >= MAX_FILES) {
        nextError = `You can attach up to ${MAX_FILES} files.`;
        break;
      }
      if (file.size > MAX_FILE_BYTES) {
        nextError = `${file.name} is too large (${formatFileSize(file.size)}). Max file size is ${formatFileSize(MAX_FILE_BYTES)}.`;
        continue;
      }
      if (file.size === 0) {
        nextError = `${file.name} is empty.`;
        continue;
      }
      if (total + file.size > MAX_TOTAL_BYTES) {
        nextError = `${file.name} does not fit: all files together can have ${formatFileSize(MAX_TOTAL_BYTES)}.`;
        continue;
      }

      const data = await readAsBase64(file).catch(() => null);
      if (data === null) {
        nextError = `${file.name} could not be read.`;
        continue;
      }
      total += file.size;
      const isImage = MODEL_IMAGES.has(file.type);
      added.push({
        file,
        data,
        isImage,
        previewUrl: isImage ? URL.createObjectURL(file) : undefined,
      });
    }

    setFiles((prev) => [...prev, ...added]);
    setAttachmentError(nextError);
    // Reset input so the same file can be re-selected
    e.target.value = '';
    setTimeout(() => textareaRef.current?.focus(), 0);
  };

  const removeFile = (index: number) => {
    release(files[index]!);
    setFiles((prev) => prev.filter((_, i) => i !== index));
    setAttachmentError(null);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const hasContent = value.trim() || files.length > 0;
    if (hasContent && !isLoading) {
      // Prompt attachments prepend their text before the user's message
      const promptPrefixes = attachments
        .filter((a) => a.type === 'prompt' && a.promptText)
        .map((a) => a.promptText!)
        .join('\n\n');
      const rawUserText = value.trim() || defaultRequest(files);
      const userText = promptPrefixes ? `${promptPrefixes}\n\n${rawUserText}` : rawUserText;
      const contextBlock = buildContextBlock(attachments);
      const finalMessage = userText + contextBlock;

      // Extract tool names for direct LLM registration (tools selected via picker)
      const directToolNames = attachments
        .filter((a) => a.type === 'tool' || a.type === 'custom-tool')
        .map((a) => a.name);

      const sent: MessageAttachment[] = files.map(({ file, data, isImage }) => ({
        type: isImage ? 'image' : 'file',
        data,
        mimeType: file.type || 'application/octet-stream',
        filename: file.name,
        size: file.size,
      }));

      onSend(
        finalMessage,
        directToolNames.length > 0 ? directToolNames : undefined,
        sent.length > 0 ? sent : undefined
      );
      setValue('');
      setAttachments([]);
      setAttachmentError(null);
      // Cleanup previews
      files.forEach(release);
      setFiles([]);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e);
    }
  };

  const handleResourceSelect = (attachment: ResourceAttachment) => {
    // Prevent duplicates
    if (attachments.some((a) => a.name === attachment.name && a.type === attachment.type)) return;
    setAttachments((prev) => [...prev, attachment]);
    // Focus back on textarea
    setTimeout(() => textareaRef.current?.focus(), 0);
  };

  const removeAttachment = (index: number) => {
    setAttachments((prev) => prev.filter((_, i) => i !== index));
  };

  const handleStop = () => {
    if (onStop) onStop();
  };

  return (
    <form onSubmit={handleSubmit} className="flex gap-3 items-end">
      {/* Hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        onChange={handleFileChange}
        className="hidden"
        aria-hidden="true"
      />

      <div className="flex-1 relative">
        {/* Files of the next message */}
        {files.length > 0 && (
          <div className="flex flex-wrap gap-2 mb-2 px-1">
            {files.map(({ file, previewUrl }, index) => (
              <div
                key={previewUrl ?? `${file.name}-${index}`}
                className={`relative group/file h-16 rounded-lg overflow-hidden border border-border dark:border-dark-border ${previewUrl ? 'w-16' : 'flex max-w-[200px] items-center gap-2 pl-3 pr-6'}`}
              >
                {previewUrl ? (
                  <img src={previewUrl} alt={file.name} className="w-full h-full object-cover" />
                ) : (
                  <>
                    <FileText className="w-5 h-5 flex-shrink-0 text-text-muted dark:text-dark-text-muted" />
                    <span className="min-w-0 text-xs text-text-primary dark:text-dark-text-primary">
                      <span className="block truncate">{file.name}</span>
                      <span className="text-text-muted dark:text-dark-text-muted">
                        {formatFileSize(file.size)}
                      </span>
                    </span>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => removeFile(index)}
                  className="absolute top-0 right-0 p-0.5 bg-black/60 text-white rounded-bl-lg opacity-0 group-hover/file:opacity-100 focus:opacity-100 transition-opacity"
                  aria-label={`Remove ${file.name}`}
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Attachment chips */}
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mb-2 px-1">
            {attachments.map((att, index) => (
              <span
                key={`${att.type}-${att.name}-${index}`}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs font-medium ${getChipStyle(att.type)}`}
              >
                <span className="opacity-60 text-[10px]">{getChipLabel(att.type)}</span>
                <span>{att.displayName || att.name}</span>
                <button
                  type="button"
                  onClick={() => removeAttachment(index)}
                  className="ml-0.5 p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 transition-colors"
                  aria-label={`Remove ${att.displayName || att.name}`}
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        {attachmentError && (
          <div className="mb-2 px-1 text-xs text-error" role="status" aria-live="polite">
            {attachmentError}
          </div>
        )}

        <div className="flex items-end gap-1">
          {/* Resource Picker Button */}
          <ToolPicker onSelect={handleResourceSelect} disabled={isLoading} />

          {/* File Upload Button */}
          <button
            type="button"
            onClick={handleFileSelect}
            disabled={isLoading || files.length >= MAX_FILES}
            className="p-2.5 text-text-muted dark:text-dark-text-muted hover:text-primary dark:hover:text-primary hover:bg-bg-secondary dark:hover:bg-dark-bg-secondary rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            aria-label="Attach files"
            title={`Attach images or files (max ${MAX_FILES})`}
          >
            <Paperclip className="w-5 h-5" />
          </button>

          {/* Voice Input Button */}
          <VoiceButton
            onTranscription={(text) => {
              setValue((prev) => (prev ? `${prev} ${text}` : text));
              setTimeout(() => textareaRef.current?.focus(), 0);
            }}
            disabled={isLoading}
          />

          {/* Textarea */}
          <div className="flex-1">
            <textarea
              ref={textareaRef}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                files.length > 0
                  ? 'What do you want to know about it?'
                  : attachments.length > 0
                    ? 'Ask about the attached context...'
                    : placeholder
              }
              disabled={isLoading}
              rows={1}
              className="w-full px-4 py-3 bg-bg-tertiary dark:bg-dark-bg-tertiary text-text-primary dark:text-dark-text-primary placeholder:text-text-muted dark:placeholder:text-dark-text-muted border border-border dark:border-dark-border rounded-xl resize-none focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary disabled:opacity-50 disabled:cursor-not-allowed transition-all"
            />
          </div>
        </div>
      </div>

      {/* Send or Stop button */}
      {isLoading ? (
        <button
          type="button"
          onClick={handleStop}
          className="px-4 py-3 bg-error hover:bg-error/90 text-white rounded-xl transition-colors flex items-center justify-center"
          aria-label="Stop generation"
          title="Stop generation"
        >
          <StopCircle className="w-5 h-5" />
        </button>
      ) : (
        <button
          type="submit"
          disabled={!value.trim() && files.length === 0}
          className="px-4 py-3 bg-primary hover:bg-primary-dark text-white rounded-xl disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center justify-center"
          aria-label="Send message"
        >
          <Send className="w-5 h-5" />
        </button>
      )}
    </form>
  );
});
