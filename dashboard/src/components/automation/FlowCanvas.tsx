import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle,
  Crosshair,
  Hourglass,
  Minus,
  Plus,
  Trash,
  WarningCircle,
  XCircle,
} from "@phosphor-icons/react";
import type { AutomationConnection, AutomationStep, ConnectionType, StepType } from "../../api";
import {
  BRANCH_LABELS,
  PICKER_ACTIONS,
  PICKER_LOGIC,
  STEP_CATALOG,
  summarizeStep,
} from "./catalog";

/* =====================================================================================
 * Structured Auto-Layout Visual Workflow Canvas for Orangepost Automations.
 *
 * - Symmetric recursive tree layout: branching steps (`condition`, `wait_for_event`)
 *   automatically fan out into crisp left/right columns with smooth SVG cubic Beziers.
 * - Inline `+` insert buttons sit directly on every edge and branch leaf: click to
 *   splice a new Action or Logic node without dragging wires.
 * - Pan (drag canvas) + Zoom (controls or ⌘/Ctrl + scroll) + Fit to view.
 * - Overlay live execution / dry-run traces directly on nodes & edges!
 * ===================================================================================== */

const NODE_W = 264;
const NODE_H = 74;
const H_GAP = 48;
const V_GAP = 72;
const LEAF_GAP = 54;
const LEAF_BTN_H = 34;

export interface TraceOverlay {
  statusByStep: Map<string, { status: string; branch?: ConnectionType | null; summary?: string; error?: string }>;
  activeEdges: Set<string>; // `${from}::${type}`
}

interface LayoutNode {
  step: AutomationStep;
  x: number; // left edge
  y: number; // top edge
}

interface LayoutEdge {
  id: string;
  from: string;
  to: string;
  type: ConnectionType;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  midX: number;
  midY: number;
}

interface LayoutSlot {
  id: string;
  from: string;
  type: ConnectionType;
  x: number; // center x
  y: number; // top y of + button
  x1: number;
  y1: number;
}

function branchSlotsFor(type: StepType): ConnectionType[] {
  if (type === "condition") return ["condition_met", "condition_not_met"];
  if (type === "wait_for_event") return ["event_received", "timeout"];
  return ["default"];
}

/** Measure subtree width so sibling branches never collide. */
function computeLayout(steps: AutomationStep[], connections: AutomationConnection[]) {
  const byKey = new Map(steps.map((s) => [s.key, s]));
  const trigger = steps.find((s) => s.type === "trigger") ?? steps[0];
  if (!trigger) return { nodes: [] as LayoutNode[], edges: [] as LayoutEdge[], slots: [] as LayoutSlot[], width: 400, height: 300 };

  const outMap = new Map<string, Map<ConnectionType, string>>();
  for (const c of connections) {
    const m = outMap.get(c.from) ?? new Map<ConnectionType, string>();
    m.set(c.type ?? "default", c.to);
    outMap.set(c.from, m);
  }

  const visitedWidth = new Set<string>();
  const widthCache = new Map<string, number>();

  function subtreeWidth(key: string): number {
    if (widthCache.has(key)) return widthCache.get(key)!;
    if (visitedWidth.has(key)) return NODE_W;
    visitedWidth.add(key);
    const step = byKey.get(key);
    if (!step) return NODE_W;
    const slots = branchSlotsFor(step.type);
    const outs = outMap.get(key);

    if (slots.length === 1) {
      const child = outs?.get(slots[0]!);
      const w = child ? Math.max(NODE_W, subtreeWidth(child)) : NODE_W;
      widthCache.set(key, w);
      return w;
    }

    const childWidths = slots.map((slot) => {
      const child = outs?.get(slot);
      return child ? subtreeWidth(child) : Math.round(NODE_W * 0.72);
    });
    const total = childWidths.reduce((a, b) => a + b, 0) + H_GAP * (slots.length - 1);
    const w = Math.max(NODE_W, total);
    widthCache.set(key, w);
    return w;
  }

  const nodes: LayoutNode[] = [];
  const edges: LayoutEdge[] = [];
  const slots: LayoutSlot[] = [];
  const placed = new Set<string>();

  function place(key: string, centerX: number, y: number) {
    if (placed.has(key)) return;
    placed.add(key);
    const step = byKey.get(key);
    if (!step) return;
    const x = Math.round(centerX - NODE_W / 2);
    nodes.push({ step, x, y });

    const outSlots = branchSlotsFor(step.type);
    const outs = outMap.get(key);
    const yBottom = y + NODE_H;

    if (outSlots.length === 1) {
      const bType = outSlots[0]!;
      const childKey = outs?.get(bType);
      if (childKey && byKey.has(childKey) && !placed.has(childKey)) {
        const childY = yBottom + V_GAP;
        edges.push({
          id: `${key}::${bType}`,
          from: key,
          to: childKey,
          type: bType,
          x1: centerX,
          y1: yBottom,
          x2: centerX,
          y2: childY,
          midX: centerX,
          midY: yBottom + V_GAP / 2,
        });
        place(childKey, centerX, childY);
      } else if (!childKey) {
        slots.push({
          id: `${key}::${bType}`,
          from: key,
          type: bType,
          x: centerX,
          y: yBottom + LEAF_GAP,
          x1: centerX,
          y1: yBottom,
        });
      }
      return;
    }

    // Multi-branch (condition or wait_for_event)
    const childWidths = outSlots.map((slot) => {
      const child = outs?.get(slot);
      return child ? subtreeWidth(child) : Math.round(NODE_W * 0.72);
    });
    const totalW = childWidths.reduce((a, b) => a + b, 0) + H_GAP * (outSlots.length - 1);
    let cursor = centerX - totalW / 2;

    outSlots.forEach((bType, idx) => {
      const colW = childWidths[idx]!;
      const colCenterX = Math.round(cursor + colW / 2);
      cursor += colW + H_GAP;

      const childKey = outs?.get(bType);
      const startX = Math.round(centerX + (idx === 0 ? -36 : 36));
      if (childKey && byKey.has(childKey) && !placed.has(childKey)) {
        const childY = yBottom + V_GAP + 14;
        edges.push({
          id: `${key}::${bType}`,
          from: key,
          to: childKey,
          type: bType,
          x1: startX,
          y1: yBottom,
          x2: colCenterX,
          y2: childY,
          midX: Math.round((startX + colCenterX) / 2),
          midY: Math.round(yBottom + (childY - yBottom) * 0.48),
        });
        place(childKey, colCenterX, childY);
      } else if (!childKey) {
        const slotY = yBottom + LEAF_GAP + 16;
        slots.push({
          id: `${key}::${bType}`,
          from: key,
          type: bType,
          x: colCenterX,
          y: slotY,
          x1: startX,
          y1: yBottom,
        });
      }
    });
  }

  const totalW = Math.max(subtreeWidth(trigger.key), NODE_W) + 160;
  place(trigger.key, Math.round(totalW / 2), 56);

  // Any orphaned steps (just in case) get laid out neatly on the side
  let orphanX = totalW + 40;
  for (const s of steps) {
    if (!placed.has(s.key)) {
      place(s.key, orphanX + NODE_W / 2, 56);
      orphanX += NODE_W + H_GAP;
    }
  }

  const minX = Math.min(...nodes.map((n) => n.x), ...slots.map((s) => s.x - 60), 0);
  const shiftX = minX < 64 ? 64 - minX : 0;
  if (shiftX) {
    for (const n of nodes) n.x += shiftX;
    for (const e of edges) { e.x1 += shiftX; e.x2 += shiftX; e.midX += shiftX; }
    for (const s of slots) { s.x += shiftX; s.x1 += shiftX; }
  }

  const maxX = Math.max(...nodes.map((n) => n.x + NODE_W), ...slots.map((s) => s.x + 80), 500) + 80;
  const maxY = Math.max(...nodes.map((n) => n.y + NODE_H), ...slots.map((s) => s.y + LEAF_BTN_H), 340) + 120;
  return { nodes, edges, slots, width: maxX, height: maxY };
}

function bezierPath(x1: number, y1: number, x2: number, y2: number): string {
  const dy = Math.max(24, Math.abs(y2 - y1) * 0.52);
  return `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`;
}

export interface FlowCanvasProps {
  steps: AutomationStep[];
  connections: AutomationConnection[];
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
  onAddStep: (fromKey: string, branch: ConnectionType, type: StepType, insertBeforeKey?: string) => void;
  onDeleteStep: (key: string) => void;
  readOnly?: boolean;
  trace?: TraceOverlay | null;
  lookups?: { templates?: Map<string, string>; segments?: Map<string, string> };
}

export function FlowCanvas({
  steps,
  connections,
  selectedKey,
  onSelect,
  onAddStep,
  onDeleteStep,
  readOnly = false,
  trace = null,
  lookups = {},
}: FlowCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [dragging, setDragging] = useState(false);
  const dragStart = useRef<{ mx: number; my: number; px: number; py: number } | null>(null);
  const [picker, setPicker] = useState<{ from: string; branch: ConnectionType; before?: string; x: number; y: number } | null>(null);
  const hasCentered = useRef(false);

  const layout = useMemo(() => computeLayout(steps, connections), [steps, connections]);

  const fitView = () => {
    const el = wrapRef.current;
    if (!el || layout.nodes.length === 0) return;
    const rect = el.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    const minX = Math.min(...layout.nodes.map((n) => n.x), ...layout.slots.map((s) => s.x - 70));
    const maxX = Math.max(...layout.nodes.map((n) => n.x + NODE_W), ...layout.slots.map((s) => s.x + 70));
    const minY = Math.min(...layout.nodes.map((n) => n.y));
    const maxY = Math.max(...layout.nodes.map((n) => n.y + NODE_H), ...layout.slots.map((s) => s.y + LEAF_BTN_H));

    const contentW = Math.max(maxX - minX, NODE_W);
    const contentH = Math.max(maxY - minY, NODE_H);
    const padX = 56;
    const padY = 48;

    const zx = (rect.width - padX * 2) / contentW;
    const zy = (rect.height - padY * 2) / contentH;
    const z = Math.max(0.55, Math.min(1, Math.min(zx, zy)));

    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;

    setZoom(Number(z.toFixed(2)));
    setPan({
      x: Math.round(rect.width / 2 - centerX * z),
      y: Math.max(24, Math.round(rect.height / 2 - centerY * z)),
    });
  };

  useEffect(() => {
    if (!hasCentered.current && layout.nodes.length > 0 && wrapRef.current) {
      // Wait a frame so flex layout with/without inspector has settled its exact rect width
      const raf = window.requestAnimationFrame(() => {
        if (!wrapRef.current) return;
        hasCentered.current = true;
        fitView();
      });
      return () => window.cancelAnimationFrame(raf);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout.nodes.length, layout.width, layout.height]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPicker(null);
        return;
      }
      if (readOnly || !selectedKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (e.key === "Delete" || e.key === "Backspace") {
        const s = steps.find((x) => x.key === selectedKey);
        if (s && s.type !== "trigger") {
          e.preventDefault();
          onDeleteStep(selectedKey);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedKey, steps, readOnly, onDeleteStep]);

  const onPointerDownBg = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest("[data-node], [data-slot], [data-picker], [data-ctrl]")) return;
    setPicker(null);
    onSelect(null);
    setDragging(true);
    dragStart.current = { mx: e.clientX, my: e.clientY, px: pan.x, py: pan.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onPointerMoveBg = (e: React.PointerEvent) => {
    if (!dragging || !dragStart.current) return;
    setPan({
      x: dragStart.current.px + (e.clientX - dragStart.current.mx),
      y: dragStart.current.py + (e.clientY - dragStart.current.my),
    });
  };

  const onPointerUpBg = () => {
    setDragging(false);
    dragStart.current = null;
  };

  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = e.deltaY > 0 ? -0.08 : 0.08;
      setZoom((z) => Number(Math.max(0.45, Math.min(1.5, z + delta)).toFixed(2)));
    } else {
      setPan((p) => ({ x: p.x - e.deltaX * 0.65, y: p.y - e.deltaY * 0.65 }));
    }
  };

  return (
    <div
      ref={wrapRef}
      onPointerDown={onPointerDownBg}
      onPointerMove={onPointerMoveBg}
      onPointerUp={onPointerUpBg}
      onWheel={onWheel}
      className="relative flex-1 min-h-0 overflow-hidden select-none"
      style={{
        background: "var(--stage)",
        backgroundImage: "radial-gradient(rgba(var(--tint), 0.08) 1px, transparent 1px)",
        backgroundSize: `${Math.round(20 * zoom)}px ${Math.round(20 * zoom)}px`,
        backgroundPosition: `${pan.x}px ${pan.y}px`,
        cursor: dragging ? "grabbing" : "grab",
      }}
    >
      {/* Transformed canvas layer */}
      <div
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: layout.width,
          height: layout.height,
          transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
          transformOrigin: "0 0",
          transition: dragging ? "none" : "transform 80ms linear",
        }}
      >
        {/* SVG Edges & Branch Connectors */}
        <svg
          width={layout.width}
          height={layout.height}
          className="absolute inset-0 pointer-events-none overflow-visible"
        >
          {layout.edges.map((e) => {
            const active = trace?.activeEdges.has(e.id) ?? false;
            const dimmed = Boolean(trace && !active);
            const stroke = active
              ? e.type === "condition_not_met"
                ? "var(--danger)"
                : e.type === "timeout"
                  ? "var(--warn)"
                  : "var(--ok)"
              : "var(--line-strong)";
            return (
              <g key={e.id} opacity={dimmed ? 0.28 : 1}>
                <path
                  d={bezierPath(e.x1, e.y1, e.x2, e.y2)}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={active ? 2.25 : 1.5}
                  strokeLinecap="round"
                />
                <circle cx={e.x2} cy={e.y2 - 2} r={3} fill={stroke} />
              </g>
            );
          })}

          {layout.slots.map((s) => (
            <path
              key={s.id}
              d={bezierPath(s.x1, s.y1, s.x, s.y)}
              fill="none"
              stroke="var(--line-strong)"
              strokeWidth={1.35}
              strokeDasharray="4 4"
              opacity={trace ? 0.22 : 0.75}
            />
          ))}
        </svg>

        {/* Edge labels + inline "+" splice buttons */}
        {layout.edges.map((e) => {
          const bMeta = BRANCH_LABELS[e.type];
          const isBranch = e.type !== "default";
          const active = trace?.activeEdges.has(e.id) ?? false;
          const badgeColor =
            bMeta.tone === "ok"
              ? { bg: "color-mix(in oklab, var(--ok) 15%, var(--stage))", color: "var(--ok)", border: "color-mix(in oklab, var(--ok) 36%, var(--stage))" }
              : bMeta.tone === "danger"
                ? { bg: "color-mix(in oklab, var(--danger) 15%, var(--stage))", color: "var(--danger)", border: "color-mix(in oklab, var(--danger) 36%, var(--stage))" }
                : bMeta.tone === "warn"
                  ? { bg: "color-mix(in oklab, var(--warn) 15%, var(--stage))", color: "var(--warn)", border: "color-mix(in oklab, var(--warn) 36%, var(--stage))" }
                  : { bg: "var(--raised)", color: "var(--muted)", border: "var(--line-strong)" };
          return (
            <div
              key={`mid-${e.id}`}
              data-slot="true"
              style={{
                position: "absolute",
                left: e.midX,
                top: e.midY,
                transform: "translate(-50%, -50%)",
                zIndex: 4,
              }}
              className="flex items-center gap-1.5"
            >
              {isBranch && (
                <span
                  className="px-2 h-[20px] inline-flex items-center rounded-full text-[11px] font-medium"
                  style={{
                    background: badgeColor.bg,
                    color: badgeColor.color,
                    border: `1px solid ${badgeColor.border}`,
                    boxShadow: active ? "0 0 0 2px var(--stage)" : undefined,
                  }}
                >
                  {bMeta.label}
                </span>
              )}
              {!readOnly && (
                <button
                  type="button"
                  title="Insert step here"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    setPicker({ from: e.from, branch: e.type, before: e.to, x: e.midX, y: e.midY + 18 });
                  }}
                  className="w-[22px] h-[22px] rounded-full grid place-items-center border transition-all hover:scale-110"
                  style={{
                    background: "var(--raised)",
                    borderColor: "var(--line-strong)",
                    color: "var(--muted)",
                  }}
                >
                  <Plus size={12} weight="bold" />
                </button>
              )}
            </div>
          );
        })}

        {/* Leaf "+" Add Step buttons */}
        {!readOnly &&
          layout.slots.map((s) => {
            const bMeta = BRANCH_LABELS[s.type];
            const isBranch = s.type !== "default";
            return (
              <div
                key={`slot-${s.id}`}
                data-slot="true"
                style={{
                  position: "absolute",
                  left: s.x,
                  top: s.y,
                  transform: "translate(-50%, 0)",
                  zIndex: 4,
                }}
                className="flex flex-col items-center gap-1"
              >
                <button
                  type="button"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    setPicker({ from: s.from, branch: s.type, x: s.x, y: s.y + 38 });
                  }}
                  className="h-[32px] px-3 rounded-full inline-flex items-center gap-1.5 text-[12px] font-medium border transition-all hover:border-[var(--accent-line)] hover:text-fg"
                  style={{
                    background: "var(--raised)",
                    borderColor: "var(--line-strong)",
                    color: "var(--muted)",
                  }}
                >
                  <Plus size={12} weight="bold" style={{ color: "var(--accent)" }} />
                  {isBranch ? `Add ${bMeta.label} step` : "Add step"}
                </button>
              </div>
            );
          })}

        {/* Workflow Step Nodes */}
        {layout.nodes.map(({ step, x, y }) => {
          const meta = STEP_CATALOG[step.type];
          const Icon = meta.Icon;
          const isSelected = selectedKey === step.key;
          const isTrigger = step.type === "trigger";
          const traceInfo = trace?.statusByStep.get(step.key);
          const dimmed = Boolean(trace && !traceInfo);

          const iconTone =
            meta.tone === "accent"
              ? { bg: "var(--accent-soft)", fg: "var(--accent)" }
              : meta.tone === "ok"
                ? { bg: "var(--ok-soft)", fg: "var(--ok)" }
                : meta.tone === "warn"
                  ? { bg: "var(--warn-soft)", fg: "var(--warn)" }
                  : meta.tone === "danger"
                    ? { bg: "var(--danger-soft)", fg: "var(--danger)" }
                    : { bg: "var(--active)", fg: "var(--fg-2)" };

          const borderColor = isSelected
            ? "var(--accent)"
            : traceInfo?.status === "completed"
              ? "color-mix(in oklab, var(--ok) 55%, var(--line))"
              : traceInfo?.status === "failed"
                ? "var(--danger)"
                : traceInfo?.status === "waiting"
                  ? "var(--warn)"
                  : isTrigger
                    ? "var(--accent-line)"
                    : "var(--line-strong)";

          const summary = summarizeStep(step, lookups);

          return (
            <div
              key={step.key}
              data-node="true"
              onClick={(ev) => {
                ev.stopPropagation();
                setPicker(null);
                onSelect(step.key);
              }}
              style={{
                position: "absolute",
                left: x,
                top: y,
                width: NODE_W,
                minHeight: NODE_H,
                background: "var(--raised)",
                border: `1px solid ${borderColor}`,
                borderRadius: 12,
                boxShadow: isSelected
                  ? "0 0 0 3px var(--accent-soft), 0 10px 28px -14px rgba(0,0,0,0.55)"
                  : "0 6px 20px -14px rgba(0,0,0,0.45)",
                opacity: dimmed ? 0.35 : 1,
                cursor: "pointer",
                zIndex: isSelected ? 6 : 3,
                transition: "border-color 140ms var(--ease), box-shadow 140ms var(--ease), opacity 180ms var(--ease)",
              }}
              className="group px-3 py-2.5 flex items-center gap-3"
            >
              <div
                className="w-[34px] h-[34px] rounded-[9px] grid place-items-center flex-none"
                style={{ background: iconTone.bg, color: iconTone.fg }}
              >
                <Icon size={17} weight={isTrigger ? "fill" : "regular"} />
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-faint">
                    {meta.label}
                  </span>
                  {traceInfo && (
                    <span className="ml-auto flex-none" title={traceInfo.error || traceInfo.summary || traceInfo.status}>
                      {traceInfo.status === "completed" && <CheckCircle size={14} weight="fill" style={{ color: "var(--ok)" }} />}
                      {traceInfo.status === "waiting" && <Hourglass size={14} weight="fill" style={{ color: "var(--warn)" }} />}
                      {traceInfo.status === "failed" && <XCircle size={14} weight="fill" style={{ color: "var(--danger)" }} />}
                      {traceInfo.status === "skipped" && <WarningCircle size={14} style={{ color: "var(--muted)" }} />}
                    </span>
                  )}
                </div>
                <div className="text-[13px] font-medium text-fg truncate mt-[1px]">
                  {step.label || meta.shortLabel}
                </div>
                <div className="text-[11.5px] text-muted truncate mono mt-[1px]">
                  {summary}
                </div>
              </div>

              {!readOnly && !isTrigger && (
                <button
                  type="button"
                  title="Delete step"
                  aria-label="Delete step"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onDeleteStep(step.key);
                  }}
                  className="icon-btn opacity-0 group-hover:opacity-100 focus-visible:opacity-100 flex-none -mr-1 hover:text-[var(--danger)]"
                >
                  <Trash size={13} />
                </button>
              )}
            </div>
          );
        })}

        {/* Floating Step Picker Popover */}
        {picker && !readOnly && (
          <div
            data-picker="true"
            onClick={(ev) => ev.stopPropagation()}
            style={{
              position: "absolute",
              left: Math.max(16, picker.x - 140),
              top: picker.y,
              width: 280,
              zIndex: 30,
            }}
            className="popover p-2"
          >
            <div className="menu-label">Actions</div>
            {PICKER_ACTIONS.map((t) => {
              const m = STEP_CATALOG[t];
              const I = m.Icon;
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    onAddStep(picker.from, picker.branch, t, picker.before);
                    setPicker(null);
                  }}
                  className="w-full flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-left hover:bg-active transition-colors"
                >
                  <span className="w-6 h-6 rounded-md grid place-items-center bg-active text-fg-2 flex-none">
                    <I size={14} />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-fg leading-tight">{m.label}</div>
                    <div className="text-[11px] text-faint truncate">{m.description}</div>
                  </div>
                </button>
              );
            })}
            <div className="menu-sep" />
            <div className="menu-label">Logic & Timing</div>
            {PICKER_LOGIC.map((t) => {
              const m = STEP_CATALOG[t];
              const I = m.Icon;
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    onAddStep(picker.from, picker.branch, t, picker.before);
                    setPicker(null);
                  }}
                  className="w-full flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-left hover:bg-active transition-colors"
                >
                  <span className="w-6 h-6 rounded-md grid place-items-center bg-warn-soft flex-none" style={{ color: "var(--warn)" }}>
                    <I size={14} />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-fg leading-tight">{m.label}</div>
                    <div className="text-[11px] text-faint truncate">{m.description}</div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom-left Zoom & Fit Controls */}
      <div
        data-ctrl="true"
        className="absolute bottom-4 left-4 z-20 flex items-center gap-1 p-1 rounded-[10px] border border-line bg-raised"
        style={{ boxShadow: "var(--shadow-pop)" }}
      >
        <button
          type="button"
          className="icon-btn"
          title="Zoom out"
          aria-label="Zoom out"
          onClick={() => setZoom((z) => Number(Math.max(0.45, z - 0.1).toFixed(2)))}
        >
          <Minus size={13} />
        </button>
        <span className="mono text-[11.5px] text-muted px-1.5 min-w-[44px] text-center">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          className="icon-btn"
          title="Zoom in"
          aria-label="Zoom in"
          onClick={() => setZoom((z) => Number(Math.min(1.5, z + 0.1).toFixed(2)))}
        >
          <Plus size={13} />
        </button>
        <div className="w-px h-4 bg-line mx-0.5" />
        <button type="button" className="icon-btn" title="Fit to view" aria-label="Fit to view" onClick={fitView}>
          <Crosshair size={13} />
        </button>
      </div>
    </div>
  );
}
