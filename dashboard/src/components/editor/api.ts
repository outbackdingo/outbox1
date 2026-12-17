/* Public prop / handle types for EmailEditor. Types only, so index.ts can export them eagerly. */
import type { Ref } from "react";
import type { EmailDoc, InsertableBlock, SelectedBlock } from "./types";

export interface EmailEditorProps {
  value: EmailDoc;
  /** Every content change. `html` = emailHtmlFromDoc(doc). Not debounced: the caller debounces saves. */
  onChange: (doc: EmailDoc, html: string) => void;
  /** Contact property keys for the variable menu (reserved first_name, last_name, email are always offered). */
  propertyKeys: string[];
  readOnly?: boolean;
  /** Sample contact values shown in variable chip tooltips and the {{ menu. */
  previewVars?: Record<string, string>;
  className?: string;

  /* ---- extensions to the spec contract ---- */
  /** Imperative handle (React 19 ref-as-prop). */
  ref?: Ref<EmailEditorHandle>;
  /** Fires when the selected settings-bearing block changes (or its attributes change). null = text selection. */
  onSelectedBlockChange?: (block: SelectedBlock | null) => void;
  /**
   * Where block settings render. "external": the host renders <BlockAttributes> (left column).
   * "inline": a small popover under the block. Default: "external" when onSelectedBlockChange is set, else "inline".
   */
  attributes?: "inline" | "external";
  /** Focus the end of the doc on mount. */
  autoFocus?: boolean;
}

export interface EmailEditorHandle {
  focus(): void;
  /** Insert (or convert the current block to) a block type at the cursor. */
  insertBlock(type: InsertableBlock): void;
  /** Insert a variable chip at the cursor. `key` without the `contact.` prefix. */
  insertVariable(key: string, fallback?: string): void;
  /** Append the unsubscribe footer block (or move the caret into the existing one). */
  insertUnsubscribeFooter(): void;
  hasUnsubscribeFooter(): boolean;
  /** Merge attrs into the block at `pos` (default: the selected block). */
  updateBlockAttributes(attrs: Record<string, unknown>, pos?: number): void;
  /** Delete the block at `pos` (default: the selected block, else the block at the cursor). */
  removeBlock(pos?: number): void;
  selectBlock(pos: number): void;
  getSelectedBlock(): SelectedBlock | null;
  undo(): void;
  redo(): void;
  /** Current doc / html straight from the editor (no waiting for onChange). */
  getDoc(): EmailDoc;
  getHtml(): string;
}
