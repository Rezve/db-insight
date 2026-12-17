"use client";

import { useMemo, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronRight, Copy } from "lucide-react";
import { toast } from "sonner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  describe,
  flatten,
  isContainer,
  summarize,
  toShellText,
  type EjsonDocument,
  type ScalarView,
  type ValueKind,
  type ViewLine,
} from "@/lib/ejson-view";
import { cn } from "@/lib/utils";

/** Which containers are open: everything above `depth`, except the overrides. */
export interface FoldState {
  /** Null means the view's own default. */
  depth: number | null;
  overrides: ReadonlyMap<string, boolean>;
}

export const INITIAL_FOLD: FoldState = { depth: null, overrides: new Map() };

// JSON opens each document and its first nested level; Tree lists documents.
const DEFAULT_DEPTH = { json: 2, tree: 0 };

const LINE_HEIGHT = 22;

const KIND_CLASS: Record<ValueKind, string> = {
  object: "text-muted-foreground",
  array: "text-muted-foreground",
  string: "text-green-700 dark:text-green-400",
  number: "text-blue-700 dark:text-blue-400",
  boolean: "text-purple-700 dark:text-purple-400",
  null: "text-zinc-500 dark:text-zinc-400 italic",
  date: "text-amber-700 dark:text-amber-400",
  objectId: "text-rose-700 dark:text-rose-400",
  other: "text-teal-700 dark:text-teal-400",
};
const KEY_CLASS = "text-sky-800 dark:text-sky-300";

async function copyValue(value: unknown) {
  try {
    await navigator.clipboard.writeText(toShellText(value));
    toast.success("Copied");
  } catch {
    toast.error("Could not copy to the clipboard");
  }
}

/** A value; text longer than `max` is cut and opens in full on click. */
function Scalar({ view, value, max }: { view: ScalarView; value: unknown; max: number }) {
  if (view.text.length <= max) return <span className={KIND_CLASS[view.kind]}>{view.text}</span>;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          title="Show the full value"
          className={cn("max-w-full truncate text-left hover:underline", KIND_CLASS[view.kind])}
        >
          {view.text.slice(0, max)}…
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[32rem] max-w-[90vw]">
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono text-xs">
          {typeof value === "string" ? value : view.text}
        </pre>
      </PopoverContent>
    </Popover>
  );
}

interface LineProps {
  line: ViewLine;
  onToggle: (line: ViewLine) => void;
}

function FoldButton({ line, onToggle }: LineProps) {
  if (line.open === undefined || line.closing) return <span className="w-4 shrink-0" />;
  const Icon = line.open ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      aria-expanded={line.open}
      aria-label={`${line.open ? "Collapse" : "Expand"} ${line.key ?? `document ${line.docIndex + 1}`}`}
      onClick={() => onToggle(line)}
      className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      <Icon className="h-3.5 w-3.5" />
    </button>
  );
}

function CopyButton({ line }: { line: ViewLine }) {
  if (line.closing || !line.view) return null;
  const label = line.key === null ? "Copy document" : "Copy value";
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={() => copyValue(line.value)}
      className="ml-2 flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
    >
      <Copy className="h-3 w-3" />
    </button>
  );
}

function TooLarge() {
  return (
    <span className="italic text-muted-foreground">
      Too large to show here. Use a projection to select fewer fields.
    </span>
  );
}

/** The document's `_id`, to tell folded documents apart. */
function DocumentId({ line }: { line: ViewLine }) {
  const id = (line.value as EjsonDocument)._id;
  if (id === undefined) return null;
  const view = describe(id);
  return (
    <span className={cn("truncate", KIND_CLASS[view.kind])}>
      {isContainer(view) ? summarize(view) : view.text.slice(0, 80)}
    </span>
  );
}

function JsonLine({ line, onToggle }: LineProps) {
  const { view } = line;
  const isRoot = line.depth === 0 && !line.closing;
  let content: React.ReactNode;
  if (!view) {
    content = <TooLarge />;
  } else if (!isContainer(view)) {
    content = <Scalar view={view} value={line.value} max={200} />;
  } else {
    const [open, close] = view.kind === "array" ? ["[", "]"] : ["{", "}"];
    content = (
      <span className={KIND_CLASS[view.kind]}>
        {line.closing ? close : line.open ? open : summarize(view)}
      </span>
    );
  }

  return (
    <div
      className={cn(
        "group flex w-max min-w-full items-center whitespace-pre pr-4 hover:bg-accent/60",
        isRoot && line.docIndex > 0 && "border-t"
      )}
      style={{ height: LINE_HEIGHT }}
    >
      <span className="w-12 shrink-0 select-none pr-2 text-right text-[10px] tabular-nums text-muted-foreground">
        {isRoot ? line.docIndex + 1 : ""}
      </span>
      {Array.from({ length: line.depth }, (_, i) => (
        <span key={i} className="ml-2 w-2 shrink-0 self-stretch border-l" />
      ))}
      <FoldButton line={line} onToggle={onToggle} />
      {line.key !== null && !line.inArray && (
        <span>
          <span className={KEY_CLASS}>{JSON.stringify(line.key)}</span>
          <span className="text-muted-foreground">: </span>
        </span>
      )}
      {content}
      {line.comma && (line.closing || !line.open) && <span className="text-muted-foreground">,</span>}
      {isRoot && view && line.open === false && (
        <span className="ml-2">
          <DocumentId line={line} />
        </span>
      )}
      <CopyButton line={line} />
    </div>
  );
}

function TreeLine({ line, onToggle }: LineProps) {
  const { view } = line;
  const isRoot = line.depth === 0;
  return (
    <div
      className={cn(
        "group flex items-center whitespace-nowrap border-b border-border/50 px-2 hover:bg-accent/60",
        isRoot && "bg-muted/40"
      )}
      style={{ height: LINE_HEIGHT }}
    >
      <div
        className="flex w-2/5 max-w-md shrink-0 items-center gap-1 overflow-hidden pr-2"
        // Very deep nesting stops indenting so the name stays readable.
        style={{ paddingLeft: Math.min(line.depth, 14) * 16 }}
      >
        <FoldButton line={line} onToggle={onToggle} />
        {isRoot ? (
          <>
            <span className="shrink-0 tabular-nums text-muted-foreground">({line.docIndex + 1})</span>
            {view && <DocumentId line={line} />}
          </>
        ) : (
          <span
            title={line.key ?? undefined}
            className={cn("truncate", line.inArray ? "text-muted-foreground" : KEY_CLASS)}
          >
            {line.inArray ? `[${line.key}]` : line.key}
          </span>
        )}
      </div>
      <div className="flex min-w-0 flex-1 items-center">
        <span className="min-w-0 truncate">
          {!view ? (
            <TooLarge />
          ) : isContainer(view) ? (
            <span className={KIND_CLASS[view.kind]}>{summarize(view)}</span>
          ) : (
            <Scalar view={view} value={line.value} max={80} />
          )}
        </span>
        <CopyButton line={line} />
      </div>
      <span className="w-24 shrink-0 pl-2 text-muted-foreground">{view?.type ?? ""}</span>
    </div>
  );
}

interface DocumentViewerProps {
  documents: (EjsonDocument | null)[];
  mode: "json" | "tree";
  fold: FoldState;
  onFoldChange: (fold: FoldState) => void;
  /** Limits the height where the surrounding layout does not. */
  className?: string;
}

/** Nested view of documents, as foldable JSON or as field / value / type rows. */
export default function DocumentViewer({
  documents,
  mode,
  fold,
  onFoldChange,
  className,
}: DocumentViewerProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const openDepth = fold.depth ?? DEFAULT_DEPTH[mode];

  const lines = useMemo(
    () =>
      flatten(documents, (id, depth) => fold.overrides.get(id) ?? depth < openDepth, mode === "json"),
    [documents, fold.overrides, openDepth, mode]
  );

  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => LINE_HEIGHT,
    overscan: 20,
  });

  function toggle(line: ViewLine) {
    onFoldChange({ ...fold, overrides: new Map(fold.overrides).set(line.id, !line.open) });
  }

  const items = virtualizer.getVirtualItems();
  const paddingTop = items[0]?.start ?? 0;
  const paddingBottom = virtualizer.getTotalSize() - (items.at(-1)?.end ?? 0);
  const Line = mode === "json" ? JsonLine : TreeLine;

  return (
    <div className="flex min-h-0 flex-1 flex-col font-mono text-xs">
      {mode === "tree" && (
        <div className="flex shrink-0 border-b bg-zinc-50 px-2 py-1.5 font-sans font-medium text-muted-foreground dark:bg-zinc-900">
          <span className="w-2/5 max-w-md shrink-0 pl-5">Field</span>
          <span className="flex-1">Value</span>
          <span className="w-24 shrink-0 pl-2">Type</span>
        </div>
      )}
      <div ref={scrollRef} className={cn("min-h-0 flex-1 overflow-auto", className)}>
        <div className={mode === "json" ? "w-max min-w-full" : undefined} style={{ paddingTop, paddingBottom }}>
          {items.map((item) => (
            <Line key={lines[item.index].id} line={lines[item.index]} onToggle={toggle} />
          ))}
        </div>
      </div>
    </div>
  );
}
