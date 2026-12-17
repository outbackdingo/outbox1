import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, Copy } from "@phosphor-icons/react";
import { Segmented } from "./Tabs";

/* ---------- copy ---------- */

export function useCopy() {
  const [done, setDone] = useState(false);
  const t = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(t.current), []);
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); } catch { /* ignore */ }
      ta.remove();
    }
    setDone(true);
    window.clearTimeout(t.current);
    t.current = window.setTimeout(() => setDone(false), 1600);
  };
  return { done, copy };
}

export function CopyButton({ text, label, className = "", size = "sm" }: { text: string; label?: string; className?: string; size?: "sm" | "md" }) {
  const { done, copy } = useCopy();
  return (
    <button
      type="button"
      className={`btn btn-ghost ${size === "sm" ? "btn-sm" : ""} ${label ? "" : "btn-icon"} ${className}`}
      onClick={(e) => { e.stopPropagation(); e.preventDefault(); copy(text); }}
      aria-label={label ?? "Copy"}
      title={done ? "Copied" : "Copy"}
    >
      {done ? <Check size={13} weight="bold" className="text-ok" /> : <Copy size={13} />}
      {label && <span>{done ? "Copied" : label}</span>}
    </button>
  );
}

/* ---------- highlighting (neutral greys only, rule 3) ---------- */

const KEYWORDS = new Set([
  "import", "from", "export", "const", "let", "var", "await", "async", "function", "return", "new", "if", "else", "true", "false", "null",
  "undefined", "def", "print", "class", "for", "in", "of", "curl", "npm", "npx", "pip", "python", "node", "None", "True", "False",
]);

const TOKEN = /(\{\{\{[^}]*\}\}\}|\{\{[^}]*\}\})|(\/\*[\s\S]*?\*\/|\/\/[^\n]*|(?:^|(?<=\s))#[^\n]*|<!--[\s\S]*?-->)|("(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(-?\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$-]*)|([{}()[\];,.:=<>/+*|&!?-]+)/gm;

export function highlight(code: string, lang?: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  const isShell = lang === "bash" || lang === "sh" || lang === "shell" || lang === "curl";
  for (const m of code.matchAll(TOKEN)) {
    const i = m.index ?? 0;
    if (i > last) out.push(code.slice(last, i));
    const [all, tag, comment, str, num, word, punct] = m;
    let cls = "";
    if (tag) cls = "tok-tag";
    else if (comment) cls = !isShell && comment.startsWith("#") && lang !== "python" ? "" : "tok-c";
    else if (str) cls = /"\s*$/.test(str) && code.slice(i + str.length).trimStart().startsWith(":") ? "tok-k" : "tok-s";
    else if (num) cls = "tok-n";
    else if (word) cls = KEYWORDS.has(word) ? "tok-k" : "";
    else if (punct) cls = "tok-p";
    out.push(cls ? <span key={k++} className={cls}>{all}</span> : all);
    last = i + all.length;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}

/* ---------- CodeBlock ---------- */

export interface CodeTab { id: string; label: string; code: string; lang?: string }

/**
 * Code surface. Pass `code` (+ `lang`), or `tabs` for a cURL / Node / Python switch.
 * `flat` is required inside drawers, modals and popovers (no fill, no border).
 */
export function CodeBlock({ code, lang, tabs, flat, wrap, title, className = "", maxHeight }: {
  code?: string; lang?: string; tabs?: CodeTab[]; flat?: boolean; wrap?: boolean; title?: ReactNode; className?: string; maxHeight?: number;
}) {
  const [tab, setTab] = useState(tabs?.[0]?.id ?? "");
  const active = tabs?.find((t) => t.id === tab) ?? tabs?.[0];
  const text = active?.code ?? code ?? "";
  const language = active?.lang ?? lang;
  const nodes = useMemo(() => highlight(text, language), [text, language]);
  const { done, copy } = useCopy();
  return (
    <div className={`code-surface ${className}`} data-flat={flat || undefined}>
      <div className="code-head">
        <div className="min-w-0 flex items-center gap-2">
          {tabs && tabs.length > 1 ? (
            <Segmented label="Language" value={active?.id ?? ""} onChange={setTab} options={tabs.map((t) => ({ id: t.id, label: t.label }))} />
          ) : (
            <span className="text-[12px] text-muted truncate">{title ?? language ?? ""}</span>
          )}
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => copy(text)} aria-label="Copy code">
          {done ? <Check size={13} weight="bold" className="text-ok" /> : <Copy size={13} />}
          {done ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="code" data-wrap={wrap || undefined} style={maxHeight ? { maxHeight, overflowY: "auto" } : undefined}><code>{nodes}</code></pre>
    </div>
  );
}

/** One-line command or DNS value: mono, 2px left rule, wraps, copy on hover. No filled box. */
export function CommandLine({ command, className = "" }: { command: string; className?: string }) {
  return (
    <code className={`cmd-line ${className}`}>
      {command}
      <span className="cmd-copy"><CopyButton text={command} /></span>
    </code>
  );
}
