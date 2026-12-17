/* Shared types for the visual email editor. Pure TS (no runtime imports) so the serializer, the parser and
   the node test can use them without pulling in Tiptap or React. */

/** Tiptap/ProseMirror document JSON. Structurally identical to `JSONContent` from @tiptap/core. */
export interface EmailNode {
  type?: string;
  attrs?: Record<string, any>;
  content?: EmailNode[];
  marks?: { type: string; attrs?: Record<string, any>; [key: string]: any }[];
  text?: string;
  [key: string]: any;
}

export type EmailFont = "sans" | "serif" | "mono";

export interface EmailStyles {
  /** Colour around the paper (outer table). */
  background: string;
  /** Paper colour. */
  paper: string;
  /** Paper width in px, 480-720. */
  width: number;
  font: EmailFont;
  text: string;
  link: string;
  buttonBg: string;
  buttonText: string;
  /** Button corner radius in px, 0-24. */
  radius: number;
  /** Paper padding in px, 16-64. */
  padding: number;
}

export interface EmailDoc {
  version: 1;
  styles: EmailStyles;
  /** Tiptap doc JSON: `{ type: "doc", content: [...] }`. */
  content: EmailNode;
}

export type Align = "left" | "center" | "right";
export type ColumnRatio = "50/50" | "33/67" | "67/33";

/** Node type names the editor schema uses (and the serializer understands). */
export type BlockType =
  | "paragraph" | "heading" | "bulletList" | "orderedList" | "blockquote" | "codeBlock"
  | "button" | "image" | "horizontalRule" | "spacer" | "columns" | "unsubscribe" | "htmlBlock";

export interface ButtonAttrs { href: string; align: Align; bg: string | null; color: string | null; fullWidth: boolean }
export interface ImageAttrs { src: string; alt: string; width: number; widthUnit: "%" | "px"; align: Align; href: string }
export interface SpacerAttrs { height: number }
export interface ColumnsAttrs { ratio: ColumnRatio }
export interface HtmlBlockAttrs { html: string }
export interface UnsubscribeAttrs { linkText: string }

/** Blocks that have settings the composer can show in a left-column attribute strip. */
export type SelectedBlock =
  | { type: "button"; pos: number; attrs: ButtonAttrs }
  | { type: "image"; pos: number; attrs: ImageAttrs }
  | { type: "spacer"; pos: number; attrs: SpacerAttrs }
  | { type: "columns"; pos: number; attrs: ColumnsAttrs }
  | { type: "horizontalRule"; pos: number; attrs: Record<string, never> }
  | { type: "htmlBlock"; pos: number; attrs: HtmlBlockAttrs }
  | { type: "unsubscribe"; pos: number; attrs: UnsubscribeAttrs };

export type SelectedBlockType = SelectedBlock["type"];

/** Blocks that can be inserted from the slash menu or `EmailEditorHandle.insertBlock`. */
export type InsertableBlock =
  | "paragraph" | "heading1" | "heading2" | "heading3" | "bulletList" | "orderedList" | "blockquote" | "codeBlock"
  | "image" | "button" | "divider" | "spacer" | "columns" | "columnsSidebar" | "variable" | "unsubscribe" | "htmlBlock";
