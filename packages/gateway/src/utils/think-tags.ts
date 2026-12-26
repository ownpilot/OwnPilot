/**
 * Some models write their reasoning into the answer, as <think>…</think> or
 * <thinking>…</thinking>. This takes the two apart.
 */

const OPEN = /<(?:think|thinking)>/;
const CLOSE = /<\/(?:think|thinking)>/;
const OPEN_TAGS = ['<think>', '<thinking>'];
const CLOSE_TAGS = ['</think>', '</thinking>'];

interface SplitText {
  answer: string;
  thinking: string;
}

/** Splits the text of one model call while it streams in; a tag may arrive in pieces. */
export class ThinkTagSplitter {
  private pending = '';
  private skipSpace = false;
  private openTag = '';
  private block = '';
  private answer = '';
  private thinking = '';

  /** Inside a block that has not been closed yet. */
  get isThinking(): boolean {
    return this.openTag !== '';
  }

  /** What the new text adds to the answer and to the reasoning. */
  push(text: string): SplitText {
    const added: SplitText = { answer: '', thinking: '' };
    this.pending += text;
    for (;;) {
      if (this.skipSpace) {
        this.pending = this.pending.trimStart();
        if (!this.pending) break;
        this.skipSpace = false;
      }
      const tag = this.pending.match(this.isThinking ? CLOSE : OPEN);
      if (!tag) {
        const keep = partialTagLength(this.pending, this.isThinking ? CLOSE_TAGS : OPEN_TAGS);
        this.take(this.pending.slice(0, this.pending.length - keep), added);
        this.pending = this.pending.slice(this.pending.length - keep);
        break;
      }
      this.take(this.pending.slice(0, tag.index), added);
      this.pending = this.pending.slice(tag.index! + tag[0].length);
      this.skipSpace = this.isThinking; // also drop the blank lines after a block
      this.openTag = this.isThinking ? '' : tag[0];
      this.block = '';
    }
    return added;
  }

  /**
   * The model call is over. Returns the rest of its answer. With `recover`, a
   * call that gave no answer outside its reasoning answers with the reasoning:
   * some models put all they have to say there.
   */
  finish({ recover }: { recover: boolean }): SplitText {
    const added: SplitText = { answer: '', thinking: '' };
    this.take(this.pending, added);
    this.pending = '';
    if (this.isThinking && this.answer.trim()) {
      // Never closed and in the middle of an answer: the answer is about the tag.
      added.answer += this.openTag + this.block;
    } else if (recover && !this.answer.trim()) {
      added.answer += this.thinking.trim();
    }
    return added;
  }

  private take(text: string, added: SplitText): void {
    if (!text) return;
    if (!this.isThinking) {
      this.answer += text;
      added.answer += text;
      return;
    }
    const separated = !this.block && this.thinking ? `\n\n${text}` : text;
    this.block += text;
    this.thinking += separated;
    added.thinking += separated;
  }
}

/** How many characters at the end of `text` may be the start of one of the tags. */
function partialTagLength(text: string, tags: string[]): number {
  const start = text.lastIndexOf('<');
  if (start < 0) return 0;
  const end = text.slice(start);
  return tags.some((tag) => tag.startsWith(end)) ? end.length : 0;
}

/** The answer in a complete text, or its reasoning when there is no answer. */
export function stripThinkOrRecover(raw: string): string {
  if (!OPEN.test(raw)) return raw.trim();
  const splitter = new ThinkTagSplitter();
  const { answer } = splitter.push(raw);
  return (answer + splitter.finish({ recover: true }).answer).trim();
}
