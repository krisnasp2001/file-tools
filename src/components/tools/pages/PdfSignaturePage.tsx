"use client";

import * as React from "react";
import { ToolPageLayout } from "@/components/tools/ToolPageLayout";
import { FileDropzone } from "@/components/file-upload/FileDropzone";
import { Button } from "@/components/ui/Button";
import { SelectedFileItem } from "@/lib/file/types";
import { downloadBlob } from "@/lib/download/download";
import {
  SIGNATURE_FIT_RATIO,
  TrimmedSignature,
  clampMovedZone,
  clampResizedZone,
  computeFittedRect,
  trimSignatureCanvas,
} from "@/lib/pdf/signatureGeometry";
import {
  Loader2, Download, RotateCcw, CheckCircle2, AlertTriangle,
  PenLine, Trash2, X, Info, Move, Check,
  ChevronUp, ChevronDown, ChevronLeft, ChevronRight, Plus, Minus
} from "lucide-react";
import { PDFDocument } from "pdf-lib";

const RENDER_SCALE = 1.5;

interface RenderedPage {
  dataUrl: string;
  pdfWidth: number;
  pdfHeight: number;
}

interface SignatureZone {
  id: string;
  pageIndex: number;
  pdfX: number;
  pdfY: number;
  pdfW: number;
  pdfH: number;
  /** Auto-trimmed transparent PNG + natural pixel dimensions */
  signature: TrimmedSignature | null;
  /** True while user is actively drawing on the inline canvas */
  isDrawing: boolean;
}

interface ActivePadHandle {
  extractTrimmed: () => TrimmedSignature | null;
  hasUnsavedStrokes: () => boolean;
  clear: () => void;
}

interface ZoneBoxProps {
  zone: SignatureZone;
  page: RenderedPage;
  penColor: string;
  penThickness: number;
  isSelected: boolean;
  onPointerDownDrag: (e: React.PointerEvent) => void;
  onPointerDownResize: (e: React.PointerEvent) => void;
  onRemove: () => void;
  onSelect: () => void;
  onCommitSignature: (trimmed: TrimmedSignature | null) => void;
  onStartRedraw: () => void;
  onClearSignature: () => void;
  registerPadHandle: (id: string, handle: ActivePadHandle | null) => void;
  onDraftChange: (id: string, hasDraft: boolean) => void;
  /** fraction 0–1: how far down from the top of the page this zone starts */
  topFraction: number;
}

let globalZoneCounter = 0;
function getNextZoneId(pageIndex: number): string {
  globalZoneCounter += 1;
  return `z-${pageIndex}-${globalZoneCounter}`;
}

function getEffectiveDpr(): number {
  if (typeof window === "undefined") return 2;
  return Math.min(Math.max(window.devicePixelRatio || 1, 2), 3);
}

function ZoneBox({
  zone,
  page,
  penColor,
  penThickness,
  isSelected,
  onPointerDownDrag,
  onPointerDownResize,
  onRemove,
  onSelect,
  onCommitSignature,
  onStartRedraw,
  onClearSignature,
  registerPadHandle,
  onDraftChange,
  topFraction,
}: ZoneBoxProps) {
  const canvasWrapRef = React.useRef<HTMLDivElement>(null);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const padRef = React.useRef<import("signature_pad").default | null>(null);
  const prevCssSizeRef = React.useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const [hasCanvasStrokes, setHasCanvasStrokes] = React.useState(false);

  // If zone is in the top 20% of the page, flip toolbar below the box
  const toolbarBelow = topFraction < 0.20;

  const left = `${(zone.pdfX / page.pdfWidth) * 100}%`;
  const top = `${((page.pdfHeight - (zone.pdfY + zone.pdfH)) / page.pdfHeight) * 100}%`;
  const width = `${(zone.pdfW / page.pdfWidth) * 100}%`;
  const height = `${(zone.pdfH / page.pdfHeight) * 100}%`;

  const isTouchDevice =
    typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;

  const extractTrimmedFromCanvas = React.useCallback((): TrimmedSignature | null => {
    const pad = padRef.current;
    const canvas = canvasRef.current;
    if (!pad || !canvas || pad.isEmpty()) return null;
    const dpr = getEffectiveDpr();
    return trimSignatureCanvas(canvas, Math.round(6 * dpr));
  }, []);

  // Initialize & keep SignaturePad canvas buffer synchronized with CSS box size
  React.useEffect(() => {
    if (!zone.isDrawing) {
      padRef.current?.off();
      padRef.current = null;
      registerPadHandle(zone.id, null);
      return;
    }

    let cancelled = false;
    let sp: import("signature_pad").default | null = null;
    let resizeObserver: ResizeObserver | null = null;

    const syncCanvasResolution = (padInstance: import("signature_pad").default) => {
      const canvas = canvasRef.current;
      const wrap = canvasWrapRef.current;
      if (!canvas || !wrap) return;

      const rect = wrap.getBoundingClientRect();
      const cssW = rect.width;
      const cssH = rect.height;
      if (cssW < 2 || cssH < 2) return;

      const dpr = getEffectiveDpr();
      const targetW = Math.max(1, Math.round(cssW * dpr));
      const targetH = Math.max(1, Math.round(cssH * dpr));

      if (canvas.width === targetW && canvas.height === targetH) {
        prevCssSizeRef.current = { w: cssW, h: cssH };
        return;
      }

      const prevSize = prevCssSizeRef.current;
      const existingData = !padInstance.isEmpty() ? padInstance.toData() : null;

      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }

      padInstance.clear();

      if (existingData && existingData.length > 0 && prevSize.w > 0 && prevSize.h > 0) {
        const scaleX = cssW / prevSize.w;
        const scaleY = cssH / prevSize.h;
        const rescaled = existingData.map((group) => ({
          ...group,
          points: group.points.map((pt) => ({
            ...pt,
            x: pt.x * scaleX,
            y: pt.y * scaleY,
          })),
        }));
        padInstance.fromData(rescaled);
      }

      prevCssSizeRef.current = { w: cssW, h: cssH };
    };

    async function init() {
      if (!canvasRef.current || !canvasWrapRef.current) return;
      const SignaturePad = (await import("signature_pad")).default;
      if (cancelled || !canvasRef.current || !canvasWrapRef.current) return;

      sp = new SignaturePad(canvasRef.current, {
        backgroundColor: "rgba(255,255,255,0)",
        penColor,
        minWidth: penThickness * 0.5,
        maxWidth: penThickness * 1.5,
        minDistance: isTouchDevice ? 1 : 3,
        velocityFilterWeight: isTouchDevice ? 0.1 : 0.4,
        throttle: isTouchDevice ? 8 : 16,
      });

      sp.addEventListener("endStroke", () => {
        const nonEmpty = !(sp?.isEmpty() ?? true);
        setHasCanvasStrokes(nonEmpty);
        onDraftChange(zone.id, nonEmpty);
      });

      prevCssSizeRef.current = { w: 0, h: 0 };
      syncCanvasResolution(sp);
      setHasCanvasStrokes(false);
      onDraftChange(zone.id, false);

      padRef.current = sp;
      registerPadHandle(zone.id, {
        extractTrimmed: () => {
          if (!sp || !canvasRef.current || sp.isEmpty()) return null;
          const dpr = getEffectiveDpr();
          return trimSignatureCanvas(canvasRef.current, Math.round(6 * dpr));
        },
        hasUnsavedStrokes: () => !(sp?.isEmpty() ?? true),
        clear: () => {
          sp?.clear();
          setHasCanvasStrokes(false);
          onDraftChange(zone.id, false);
        },
      });

      if (typeof ResizeObserver !== "undefined" && canvasWrapRef.current) {
        resizeObserver = new ResizeObserver(() => {
          if (sp) syncCanvasResolution(sp);
        });
        resizeObserver.observe(canvasWrapRef.current);
      }
    }

    init();

    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      sp?.off();
      padRef.current = null;
      registerPadHandle(zone.id, null);
      onDraftChange(zone.id, false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zone.id, zone.isDrawing]);

  // Sync pen settings live
  React.useEffect(() => {
    if (!padRef.current) return;
    padRef.current.penColor = penColor;
    padRef.current.minWidth = penThickness * 0.5;
    padRef.current.maxWidth = penThickness * 1.5;
  }, [penColor, penThickness]);

  const handleDoneDrawing = (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const trimmed = extractTrimmedFromCanvas();
    setHasCanvasStrokes(false);
    onDraftChange(zone.id, false);
    if (trimmed) {
      onCommitSignature(trimmed);
    } else {
      // Nothing drawn: exit drawing mode without wiping an existing signature
      onCommitSignature(zone.signature);
    }
  };

  const handleClear = (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (zone.isDrawing) {
      padRef.current?.clear();
      setHasCanvasStrokes(false);
      onDraftChange(zone.id, false);
    }
    onClearSignature();
  };

  const fitted = zone.signature
    ? computeFittedRect(
        zone.pdfW,
        zone.pdfH,
        zone.signature.width,
        zone.signature.height,
        SIGNATURE_FIT_RATIO
      )
    : null;

  const hasDraftStrokes = zone.isDrawing && hasCanvasStrokes;
  const hasAnySignature = Boolean(zone.signature) || hasDraftStrokes;

  return (
    <div
      style={{ position: "absolute", left, top, width, height, zIndex: isSelected ? 20 : 10 }}
      className="group"
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest(".zone-handle")) return;
        onSelect();
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Dashed border — thicker & brighter when selected */}
      <div
        className={`absolute inset-0 border-2 border-dashed pointer-events-none rounded-sm transition-colors ${
          zone.isDrawing
            ? "border-sky-400 bg-sky-500/10"
            : isSelected
            ? "border-sky-400 bg-sky-500/5"
            : "border-sky-500/50 bg-transparent group-hover:border-sky-400/80"
        }`}
      />

      {/* ── DRAG HANDLE: inside top-left ── */}
      <div
        className={`zone-handle absolute top-0 left-0 w-7 h-7 flex items-center justify-center rounded-br-md transition-all cursor-move z-30 ${
          isSelected
            ? "bg-sky-500 text-white shadow-sm opacity-100"
            : "bg-sky-500/20 text-sky-500 opacity-60 group-hover:opacity-100 hover:bg-sky-500 hover:text-white"
        }`}
        onPointerDown={(e) => {
          e.stopPropagation();
          onPointerDownDrag(e);
        }}
        style={{ touchAction: "none" }}
        title="Geser kotak"
      >
        <Move className="w-3.5 h-3.5" />
      </div>

      {/* ── RESIZE HANDLE: inside bottom-right ── */}
      <div
        className={`zone-handle absolute bottom-0 right-0 w-7 h-7 flex items-center justify-center rounded-tl-md cursor-se-resize z-30 transition-all ${
          isSelected
            ? "bg-sky-500/30 text-sky-600 opacity-100 hover:bg-sky-500 hover:text-white"
            : "bg-sky-500/15 text-sky-500 opacity-60 group-hover:opacity-100 hover:bg-sky-500 hover:text-white"
        }`}
        onPointerDown={(e) => {
          e.stopPropagation();
          onPointerDownResize(e);
        }}
        style={{ touchAction: "none" }}
        title="Ubah ukuran"
      >
        <svg className="w-3.5 h-3.5" viewBox="0 0 16 16" fill="currentColor">
          <path d="M14 10l-4 4h4v-4zM10 14H6l8-8v4l-4 4zM2 14l12-12H10L2 10v4z" opacity=".4" />
          <path d="M10 14H6l8-8v4l-4 4z" />
        </svg>
      </div>

      {/* ── UNIFIED TOOLBAR: flips below zone if near top of page ── */}
      <div
        className={`zone-handle absolute right-0 flex items-center gap-1 z-30 transition-all ${
          toolbarBelow ? "top-full mt-1" : "-top-10"
        } ${
          isSelected || zone.isDrawing
            ? "opacity-100 scale-100"
            : "opacity-0 scale-95 group-hover:opacity-100 group-hover:scale-100"
        }`}
      >
        {zone.isDrawing ? (
          hasDraftStrokes && (
            <button
              type="button"
              onPointerDown={handleDoneDrawing}
              onTouchEnd={(e) => {
                e.stopPropagation();
                e.preventDefault();
              }}
              onClick={(e) => e.stopPropagation()}
              className="zone-handle h-8 px-2.5 flex items-center justify-center gap-1 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white shadow-md text-xs font-medium transition-colors"
              title="Selesai & rapikan TTD ke tengah kotak"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Pas</span>
            </button>
          )
        ) : (
          <button
            type="button"
            onPointerDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              onStartRedraw();
            }}
            onTouchEnd={(e) => {
              e.stopPropagation();
              e.preventDefault();
            }}
            onClick={(e) => e.stopPropagation()}
            className="zone-handle w-8 h-8 flex items-center justify-center rounded-lg bg-white shadow-md border border-slate-200 text-slate-600 hover:text-sky-600 hover:bg-slate-50 transition-colors"
            title="Gambar ulang TTD"
          >
            <PenLine className="w-3.5 h-3.5" />
          </button>
        )}

        {hasAnySignature && (
          <button
            type="button"
            onPointerDown={handleClear}
            onTouchEnd={(e) => {
              e.stopPropagation();
              e.preventDefault();
            }}
            onClick={(e) => e.stopPropagation()}
            className="zone-handle w-8 h-8 flex items-center justify-center rounded-lg bg-white shadow-md border border-slate-200 text-slate-500 hover:text-red-500 active:text-red-500 active:bg-red-50 hover:bg-slate-50 transition-colors"
            title="Hapus TTD"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        )}

        <button
          type="button"
          onPointerDown={(e) => {
            e.stopPropagation();
            e.preventDefault();
            onRemove();
          }}
          onTouchEnd={(e) => {
            e.stopPropagation();
            e.preventDefault();
          }}
          onClick={(e) => e.stopPropagation()}
          className="zone-handle w-8 h-8 flex items-center justify-center rounded-lg bg-white shadow-md border border-slate-200 text-slate-500 hover:text-red-500 active:text-red-500 active:bg-red-50 hover:bg-slate-50 transition-colors"
          title="Hapus Kotak"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* ── CONTENT: Either active Drawing Canvas OR Auto-trimmed WYSIWYG Preview ── */}
      {zone.isDrawing ? (
        <div ref={canvasWrapRef} className="absolute inset-0 w-full h-full overflow-hidden">
          <canvas
            ref={canvasRef}
            className="w-full h-full touch-none block cursor-crosshair"
            onPointerDown={(e) => {
              e.stopPropagation();
              onSelect();
            }}
            onClick={(e) => e.stopPropagation()}
          />
          {!hasDraftStrokes && (
            <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-sky-500/60">
              <PenLine className="w-4 h-4 mb-0.5" />
              <span className="text-[9px] sm:text-[10px] font-medium uppercase tracking-wider">
                Tanda Tangan
              </span>
            </div>
          )}
        </div>
      ) : (
        <div
          className="absolute inset-0 w-full h-full cursor-move"
          style={{ touchAction: "none" }}
          onPointerDown={(e) => {
            e.stopPropagation();
            onSelect();
            onPointerDownDrag(e);
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            onStartRedraw();
          }}
          title="Seret untuk geser · Klik ganda untuk gambar ulang"
        >
          {zone.signature && fitted && (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={zone.signature.dataUrl}
              alt="Tanda tangan"
              draggable={false}
              className="absolute pointer-events-none select-none"
              style={{
                left: `${fitted.leftPct}%`,
                top: `${fitted.topPct}%`,
                width: `${fitted.widthPct}%`,
                height: `${fitted.heightPct}%`,
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}

// ── Main Page ────────────────────────────────────────────────────────────────
export function PdfSignaturePage({ hideHeader }: { hideHeader?: boolean }) {
  const [files, setFiles] = React.useState<SelectedFileItem[]>([]);
  const [isRendering, setIsRendering] = React.useState(false);
  const [isProcessing, setIsProcessing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<{ data: Blob; fileName: string } | null>(null);
  const [renderedPages, setRenderedPages] = React.useState<RenderedPage[]>([]);
  const [zones, setZones] = React.useState<SignatureZone[]>([]);
  const [sigSizePct, setSigSizePct] = React.useState(20);
  const [selectedZoneId, setSelectedZoneId] = React.useState<string | null>(null);

  // Pen settings (global, synced to all active zone pads)
  const [penColor, setPenColor] = React.useState("#000000");
  const [penThickness, setPenThickness] = React.useState(2);

  // Track zones that currently have unsaved strokes on their live canvas
  const [draftZones, setDraftZones] = React.useState<Set<string>>(new Set());
  const onDraftChange = React.useCallback((id: string, hasDraft: boolean) => {
    setDraftZones((prev) => {
      const next = new Set(prev);
      if (hasDraft) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const padHandles = React.useRef<Map<string, ActivePadHandle>>(new Map());
  const registerPadHandle = React.useCallback((id: string, handle: ActivePadHandle | null) => {
    if (handle) padHandles.current.set(id, handle);
    else padHandles.current.delete(id);
  }, []);

  const suppressNextClick = React.useRef(false);
  const pageContainerRefs = React.useRef<(HTMLDivElement | null)[]>([]);
  const pagesWrapRef = React.useRef<HTMLDivElement>(null);
  const currentFile = files.find((f) => f.status === "ready")?.file;

  const signedCount = React.useMemo(() => {
    let count = 0;
    for (const z of zones) {
      if (z.signature || draftZones.has(z.id)) count += 1;
    }
    return count;
  }, [zones, draftZones]);

  // Commit any active drawing zone(s) by auto-trimming their ink bounding box
  const commitActiveDrawings = React.useCallback((excludeId?: string) => {
    setZones((prev) => {
      let changed = false;
      const next = prev.map((z) => {
        if (!z.isDrawing || z.id === excludeId) return z;
        const handle = padHandles.current.get(z.id);
        const trimmed = handle?.extractTrimmed() ?? null;
        if (trimmed) {
          changed = true;
          return { ...z, signature: trimmed, isDrawing: false };
        }
        if (z.signature) {
          changed = true;
          return { ...z, isDrawing: false };
        }
        return z;
      });
      return changed ? next : prev;
    });
  }, []);

  // Auto-scroll when PDF is loaded
  React.useEffect(() => {
    if (renderedPages.length > 0 && pagesWrapRef.current) {
      setTimeout(() => {
        pagesWrapRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 100);
    }
  }, [renderedPages.length]);

  // Render PDF
  React.useEffect(() => {
    let cancelled = false;
    if (!currentFile) {
      queueMicrotask(() => {
        if (!cancelled) {
          setRenderedPages([]);
          setZones([]);
          setDraftZones(new Set());
          setSelectedZoneId(null);
          setResult(null);
        }
      });
      return;
    }
    async function render() {
      setIsRendering(true);
      setError(null);
      setResult(null);
      try {
        const buf = await currentFile!.arrayBuffer();
        const pdfjsLib = await import("pdfjs-dist");
        if (!pdfjsLib.GlobalWorkerOptions.workerSrc && typeof window !== "undefined") {
          pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
        }
        const doc = await pdfjsLib.getDocument({ data: buf.slice(0) }).promise;
        const pages: RenderedPage[] = [];
        for (let i = 1; i <= doc.numPages; i++) {
          if (cancelled) return;
          const pg = await doc.getPage(i);
          const uv = pg.getViewport({ scale: 1 });
          const vp = pg.getViewport({ scale: RENDER_SCALE });
          const c = document.createElement("canvas");
          c.width = vp.width;
          c.height = vp.height;
          await pg.render({ canvas: c, canvasContext: c.getContext("2d")!, viewport: vp }).promise;
          pages.push({
            dataUrl: c.toDataURL("image/jpeg", 0.88),
            pdfWidth: uv.width,
            pdfHeight: uv.height,
          });
        }
        if (!cancelled) {
          setRenderedPages(pages);
          setZones([]);
          setDraftZones(new Set());
          setSelectedZoneId(null);
        }
      } catch (e: unknown) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Failed to render PDF.");
      } finally {
        if (!cancelled) setIsRendering(false);
      }
    }
    render();
    return () => {
      cancelled = true;
    };
  }, [currentFile]);

  // Click on page → if a zone has active strokes, commit & center it first; otherwise add a new zone
  const handlePageClick = (e: React.MouseEvent<HTMLDivElement>, pageIndex: number) => {
    if (suppressNextClick.current) {
      suppressNextClick.current = false;
      return;
    }

    // If a zone is currently being drawn with strokes, clicking outside commits & centers it
    const activeDrawingWithStrokes = zones.some(
      (z) => z.isDrawing && (padHandles.current.get(z.id)?.hasUnsavedStrokes() ?? false)
    );
    if (activeDrawingWithStrokes) {
      commitActiveDrawings();
      setSelectedZoneId(null);
      setResult(null);
      return;
    }

    // Otherwise commit any other drawing zones and add a new zone at the click point
    commitActiveDrawings();

    const page = renderedPages[pageIndex];
    const rect = e.currentTarget.getBoundingClientRect();
    const scaleX = page.pdfWidth / rect.width;
    const scaleY = page.pdfHeight / rect.height;
    const pdfW = (sigSizePct / 100) * page.pdfWidth;
    const pdfH = pdfW * 0.42;
    let pdfX = (e.clientX - rect.left) * scaleX - pdfW / 2;
    let pdfY = (rect.height - (e.clientY - rect.top)) * scaleY - pdfH / 2;
    pdfX = Math.max(0, Math.min(pdfX, page.pdfWidth - pdfW));
    pdfY = Math.max(0, Math.min(pdfY, page.pdfHeight - pdfH));
    const id = getNextZoneId(pageIndex);

    setZones((z) => [
      ...z,
      { id, pageIndex, pdfX, pdfY, pdfW, pdfH, signature: null, isDrawing: true },
    ]);
    setSelectedZoneId(id);
    setResult(null);
  };

  // Drag handle → move zone (Pointer Events, accurate CSS→PDF scale)
  const makeDragHandler = (zone: SignatureZone) => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();

    // Commit active strokes into a trimmed image before dragging so it stays crisp & centered
    if (zone.isDrawing && (padHandles.current.get(zone.id)?.hasUnsavedStrokes() ?? false)) {
      commitActiveDrawings();
    }
    setSelectedZoneId(zone.id);

    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startY = e.clientY;
    const startPdfX = zone.pdfX;
    const startPdfY = zone.pdfY;
    let moved = false;

    const onMove = (me: PointerEvent) => {
      const container = pageContainerRefs.current[zone.pageIndex];
      if (!container) return;
      const page = renderedPages[zone.pageIndex];
      const rect = container.getBoundingClientRect();
      if (!moved && (Math.abs(me.clientX - startX) > 3 || Math.abs(me.clientY - startY) > 3)) {
        moved = true;
      }
      const nextPos = clampMovedZone(
        { pdfX: startPdfX, pdfY: startPdfY },
        { pdfW: zone.pdfW, pdfH: zone.pdfH },
        me.clientX - startX,
        me.clientY - startY,
        page.pdfWidth,
        page.pdfHeight,
        rect.width,
        rect.height
      );
      setZones((zs) =>
        zs.map((z) => (z.id === zone.id ? { ...z, pdfX: nextPos.pdfX, pdfY: nextPos.pdfY } : z))
      );
      setResult(null);
    };

    const onUp = () => {
      if (moved) suppressNextClick.current = true;
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
    };

    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
  };

  // Resize handle → resize zone (Pointer Events, anchored top-left, accurate CSS→PDF scale)
  const makeResizeHandler = (zone: SignatureZone) => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();

    // Commit active strokes into a trimmed image before resizing so aspect ratio & centering stay exact
    if (zone.isDrawing && (padHandles.current.get(zone.id)?.hasUnsavedStrokes() ?? false)) {
      commitActiveDrawings();
    }
    setSelectedZoneId(zone.id);

    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startY = e.clientY;
    const startBox = {
      pdfX: zone.pdfX,
      pdfY: zone.pdfY,
      pdfW: zone.pdfW,
      pdfH: zone.pdfH,
    };

    const onMove = (me: PointerEvent) => {
      const container = pageContainerRefs.current[zone.pageIndex];
      if (!container) return;
      const page = renderedPages[zone.pageIndex];
      const rect = container.getBoundingClientRect();
      const nextBox = clampResizedZone(
        startBox,
        me.clientX - startX,
        me.clientY - startY,
        page.pdfWidth,
        page.pdfHeight,
        rect.width,
        rect.height
      );
      setZones((zs) =>
        zs.map((z) =>
          z.id === zone.id
            ? { ...z, pdfX: nextBox.pdfX, pdfY: nextBox.pdfY, pdfW: nextBox.pdfW, pdfH: nextBox.pdfH }
            : z
        )
      );
      setResult(null);
    };

    const onUp = () => {
      suppressNextClick.current = true;
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
    };

    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
  };

  // Nudge / resize selected zone (for D-pad buttons & keyboard)
  const NUDGE = 8;
  const nudgeZone = React.useCallback(
    (dx: number, dy: number) => {
      setZones((zs) =>
        zs.map((z) => {
          if (z.id !== selectedZoneId) return z;
          const page = renderedPages[z.pageIndex];
          if (!page) return z;
          return {
            ...z,
            pdfX: Math.max(0, Math.min(z.pdfX + dx, page.pdfWidth - z.pdfW)),
            pdfY: Math.max(0, Math.min(z.pdfY + dy, page.pdfHeight - z.pdfH)),
          };
        })
      );
      setResult(null);
    },
    [selectedZoneId, renderedPages]
  );

  const scaleZone = React.useCallback(
    (factor: number) => {
      setZones((zs) =>
        zs.map((z) => {
          if (z.id !== selectedZoneId) return z;
          const page = renderedPages[z.pageIndex];
          if (!page) return z;
          const newW = Math.max(40, Math.min(z.pdfW * factor, page.pdfWidth));
          const newH = Math.max(20, Math.min(z.pdfH * factor, page.pdfHeight));
          const centerX = z.pdfX + z.pdfW / 2;
          const centerY = z.pdfY + z.pdfH / 2;
          const newX = Math.max(0, Math.min(centerX - newW / 2, page.pdfWidth - newW));
          const newY = Math.max(0, Math.min(centerY - newH / 2, page.pdfHeight - newH));
          return { ...z, pdfX: newX, pdfY: newY, pdfW: newW, pdfH: newH };
        })
      );
      setResult(null);
    },
    [selectedZoneId, renderedPages]
  );

  // Keyboard arrow nudge for selected zone
  React.useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!selectedZoneId) return;
      const tag = (document.activeElement as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "CANVAS") return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        nudgeZone(-NUDGE, 0);
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        nudgeZone(NUDGE, 0);
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        nudgeZone(0, NUDGE);
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        nudgeZone(0, -NUDGE);
      }
      if (e.key === "+" || e.key === "=") scaleZone(1.1);
      if (e.key === "-") scaleZone(0.9);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [selectedZoneId, nudgeZone, scaleZone]);

  const removeZone = (id: string) => {
    padHandles.current.delete(id);
    setZones((zs) => zs.filter((z) => z.id !== id));
    setDraftZones((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    if (selectedZoneId === id) setSelectedZoneId(null);
    setResult(null);
  };

  const updateSigSize = (pct: number) => {
    setSigSizePct(pct);
    setZones((zs) =>
      zs.map((z) => {
        const page = renderedPages[z.pageIndex];
        if (!page) return z;
        const pdfW = (pct / 100) * page.pdfWidth;
        const pdfH = pdfW * 0.42;
        const centerX = z.pdfX + z.pdfW / 2;
        const centerY = z.pdfY + z.pdfH / 2;
        return {
          ...z,
          pdfW,
          pdfH,
          pdfX: Math.max(0, Math.min(centerX - pdfW / 2, page.pdfWidth - pdfW)),
          pdfY: Math.max(0, Math.min(centerY - pdfH / 2, page.pdfHeight - pdfH)),
        };
      })
    );
    setResult(null);
  };

  // Apply all signed zones to PDF using the exact same trimmed PNG & fitted rect math as preview
  const handleApply = async () => {
    if (!currentFile || signedCount === 0) return;
    setIsProcessing(true);
    setError(null);
    try {
      // Snapshot & auto-trim any zones still in drawing mode so preview & export stay 100% synced
      const resolvedZones = zones.map((z) => {
        if (!z.isDrawing) return z;
        const handle = padHandles.current.get(z.id);
        const trimmed = handle?.extractTrimmed() ?? null;
        if (trimmed) {
          return { ...z, signature: trimmed, isDrawing: false };
        }
        return z.signature ? { ...z, isDrawing: false } : z;
      });
      setZones(resolvedZones);

      const buf = await currentFile.arrayBuffer();
      const pdfDoc = await PDFDocument.load(buf);
      const pdfPages = pdfDoc.getPages();

      for (const zone of resolvedZones) {
        if (!zone.signature) continue;

        const base64 = zone.signature.dataUrl.split(",")[1];
        if (!base64) continue;

        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const png = await pdfDoc.embedPng(bytes);
        const pg = pdfPages[zone.pageIndex];
        const renderedPage = renderedPages[zone.pageIndex];

        if (pg && renderedPage) {
          const { width: actualPageW, height: actualPageH } = pg.getSize();
          const boxX = (zone.pdfX / renderedPage.pdfWidth) * actualPageW;
          const boxY = (zone.pdfY / renderedPage.pdfHeight) * actualPageH;
          const boxW = (zone.pdfW / renderedPage.pdfWidth) * actualPageW;
          const boxH = (zone.pdfH / renderedPage.pdfHeight) * actualPageH;

          const fitted = computeFittedRect(
            boxW,
            boxH,
            png.width,
            png.height,
            SIGNATURE_FIT_RATIO
          );

          pg.drawImage(png, {
            x: boxX + fitted.x,
            y: boxY + fitted.y,
            width: fitted.width,
            height: fitted.height,
          });
        }
      }

      const pdfBytes = await pdfDoc.save();
      const blob = new Blob([pdfBytes.buffer as ArrayBuffer], { type: "application/pdf" });
      setResult({
        data: blob,
        fileName: `${currentFile.name.replace(/\.[^/.]+$/, "")}_signed.pdf`,
      });
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to apply signatures.");
    } finally {
      setIsProcessing(false);
    }
  };

  const handleReset = () => {
    setFiles([]);
    setResult(null);
    setError(null);
    setRenderedPages([]);
    setZones([]);
    setDraftZones(new Set());
    setSelectedZoneId(null);
    padHandles.current.clear();
  };

  const breadcrumbs = [
    { label: "Home", href: "/" },
    { label: "PDF Tools", href: "/categories/pdf" },
    { label: "Sign PDF", href: "/tools/pdf-sign" },
  ];

  return (
    <ToolPageLayout
      hideHeader={hideHeader}
      breadcrumbs={breadcrumbs}
      title="Sign PDF"
      description="Upload PDF, klik untuk tambah kotak TTD, gambar langsung di dalamnya. Goresan otomatis dirapikan ke tengah kotak."
      badge="Client-side"
      workspace={
        <div className="max-w-4xl mx-auto space-y-5">
          {/* Upload */}
          <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-6 backdrop-blur space-y-4">
            <h2 className="text-lg font-semibold text-slate-200 flex items-center gap-2">
              <PenLine className="w-5 h-5 text-sky-400" /> Upload PDF Document
            </h2>
            <FileDropzone
              value={files}
              onChange={setFiles}
              accept={[".pdf", "application/pdf"]}
              multiple={false}
              maxSize={100 * 1024 * 1024}
            />
            {isRendering && (
              <div className="flex items-center gap-2 text-sm text-slate-400">
                <Loader2 className="w-4 h-4 animate-spin" /> Rendering halaman...
              </div>
            )}
          </div>

          {renderedPages.length > 0 && (
            <>
              {/* Controls */}
              <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 backdrop-blur flex flex-wrap gap-4 items-end">
                {/* Box size */}
                <div className="flex-1 min-w-40 space-y-1">
                  <label className="text-xs font-medium text-slate-300">
                    Ukuran kotak: {sigSizePct}%
                  </label>
                  <input
                    type="range"
                    min={8}
                    max={55}
                    value={sigSizePct}
                    onChange={(e) => updateSigSize(Number(e.target.value))}
                    className="w-full accent-sky-500"
                  />
                </div>
                {/* Pen thickness */}
                <div className="flex-1 min-w-40 space-y-1">
                  <label className="text-xs font-medium text-slate-300">
                    Ketebalan pena: {penThickness}px
                  </label>
                  <input
                    type="range"
                    min={1}
                    max={6}
                    step={0.5}
                    value={penThickness}
                    onChange={(e) => setPenThickness(Number(e.target.value))}
                    className="w-full accent-slate-400"
                  />
                </div>
                {/* Pen color */}
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-300">Warna pena</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={penColor}
                      onChange={(e) => setPenColor(e.target.value)}
                      className="w-9 h-9 rounded-lg border border-slate-700 cursor-pointer bg-transparent"
                    />
                    <span className="text-xs text-slate-400">{penColor.toUpperCase()}</span>
                  </div>
                </div>
                {/* Hint */}
                <div className="flex items-start gap-2 bg-slate-800/80 border border-slate-700 text-slate-400 rounded-xl px-3 py-2 text-xs w-full sm:w-auto">
                  <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>
                    Klik halaman untuk tambah kotak, gambar TTD lalu klik{" "}
                    <strong className="text-emerald-400">Pas</strong> (atau klik luar kotak) agar
                    otomatis di-trim rapi ke tengah. Seret kotak untuk geser, tarik ↘ untuk resize.
                  </span>
                </div>
              </div>

              {/* Mobile D-pad for selected zone */}
              {selectedZoneId && (
                <div className="bg-slate-900/60 border border-sky-800/50 rounded-2xl p-5 backdrop-blur space-y-4">
                  <p className="text-sm font-medium text-sky-300 text-center">
                    📱 Geser Kotak TTD Aktif
                  </p>
                  {/* Arrow D-pad */}
                  <div className="flex flex-col items-center gap-1">
                    <button
                      type="button"
                      aria-label="Geser atas"
                      onPointerDown={(e) => {
                        e.preventDefault();
                        nudgeZone(0, NUDGE);
                      }}
                      className="w-11 h-11 flex items-center justify-center rounded-xl bg-slate-800 border border-slate-700 text-slate-300 active:bg-sky-600 active:text-white transition-colors touch-manipulation"
                    >
                      <ChevronUp className="w-5 h-5" />
                    </button>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        aria-label="Geser kiri"
                        onPointerDown={(e) => {
                          e.preventDefault();
                          nudgeZone(-NUDGE, 0);
                        }}
                        className="w-11 h-11 flex items-center justify-center rounded-xl bg-slate-800 border border-slate-700 text-slate-300 active:bg-sky-600 active:text-white transition-colors touch-manipulation"
                      >
                        <ChevronLeft className="w-5 h-5" />
                      </button>
                      <div className="w-11 h-11 flex items-center justify-center rounded-xl bg-sky-600/10 border border-sky-500/30 text-sky-400 text-xs font-bold">
                        TTD
                      </div>
                      <button
                        type="button"
                        aria-label="Geser kanan"
                        onPointerDown={(e) => {
                          e.preventDefault();
                          nudgeZone(NUDGE, 0);
                        }}
                        className="w-11 h-11 flex items-center justify-center rounded-xl bg-slate-800 border border-slate-700 text-slate-300 active:bg-sky-600 active:text-white transition-colors touch-manipulation"
                      >
                        <ChevronRight className="w-5 h-5" />
                      </button>
                    </div>
                    <button
                      type="button"
                      aria-label="Geser bawah"
                      onPointerDown={(e) => {
                        e.preventDefault();
                        nudgeZone(0, -NUDGE);
                      }}
                      className="w-11 h-11 flex items-center justify-center rounded-xl bg-slate-800 border border-slate-700 text-slate-300 active:bg-sky-600 active:text-white transition-colors touch-manipulation"
                    >
                      <ChevronDown className="w-5 h-5" />
                    </button>
                  </div>
                  {/* Scale buttons */}
                  <div className="flex items-center justify-center gap-3">
                    <button
                      type="button"
                      onPointerDown={(e) => {
                        e.preventDefault();
                        scaleZone(0.9);
                      }}
                      className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-slate-300 active:bg-red-600/30 active:border-red-500 transition-colors touch-manipulation text-sm font-medium"
                    >
                      <Minus className="w-4 h-4" /> Perkecil
                    </button>
                    <button
                      type="button"
                      onPointerDown={(e) => {
                        e.preventDefault();
                        scaleZone(1.1);
                      }}
                      className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-slate-300 active:bg-emerald-600/30 active:border-emerald-500 transition-colors touch-manipulation text-sm font-medium"
                    >
                      <Plus className="w-4 h-4" /> Perbesar
                    </button>
                  </div>
                  <p className="text-xs text-slate-500 text-center">
                    Keyboard: ← → ↑ ↓ / + - · Klik kotak lain untuk pilih
                  </p>
                </div>
              )}

              {/* Pages */}
              <div ref={pagesWrapRef} className="space-y-4 pt-4">
                {renderedPages.map((pg, idx) => {
                  const pageZones = zones.filter((z) => z.pageIndex === idx);
                  return (
                    <div
                      key={idx}
                      className="bg-slate-900/60 border border-slate-800 rounded-2xl overflow-hidden"
                    >
                      <div className="px-4 py-2 border-b border-slate-800 flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-300">Halaman {idx + 1}</span>
                        <span className="text-slate-500">
                          {pageZones.length > 0
                            ? `${pageZones.length} kotak · tap area kosong untuk tambah`
                            : "Tap halaman untuk tambah kotak TTD"}
                        </span>
                      </div>
                      {/* overflow-visible so toolbar/handles never get clipped by the card edge */}
                      <div
                        ref={(el) => {
                          pageContainerRefs.current[idx] = el;
                        }}
                        className="relative cursor-crosshair w-full select-none overflow-visible"
                        style={{ aspectRatio: `${pg.pdfWidth} / ${pg.pdfHeight}` }}
                        onClick={(e) => handlePageClick(e, idx)}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={pg.dataUrl}
                          alt={`Halaman ${idx + 1}`}
                          className="absolute inset-0 w-full h-full object-fill"
                          draggable={false}
                        />
                        {pageZones.map((zone) => (
                          <ZoneBox
                            key={zone.id}
                            zone={zone}
                            page={pg}
                            penColor={penColor}
                            penThickness={penThickness}
                            isSelected={selectedZoneId === zone.id}
                            onPointerDownDrag={makeDragHandler(zone)}
                            onPointerDownResize={makeResizeHandler(zone)}
                            onRemove={() => removeZone(zone.id)}
                            onSelect={() => {
                              commitActiveDrawings(zone.id);
                              setSelectedZoneId(zone.id);
                            }}
                            onCommitSignature={(trimmed) => {
                              setZones((zs) =>
                                zs.map((z) =>
                                  z.id === zone.id
                                    ? {
                                        ...z,
                                        signature: trimmed,
                                        isDrawing: trimmed ? false : true,
                                      }
                                    : z
                                )
                              );
                              setResult(null);
                            }}
                            onStartRedraw={() => {
                              commitActiveDrawings(zone.id);
                              setZones((zs) =>
                                zs.map((z) => (z.id === zone.id ? { ...z, isDrawing: true } : z))
                              );
                              setSelectedZoneId(zone.id);
                              setResult(null);
                            }}
                            onClearSignature={() => {
                              setZones((zs) =>
                                zs.map((z) =>
                                  z.id === zone.id
                                    ? { ...z, signature: null, isDrawing: true }
                                    : z
                                )
                              );
                              setResult(null);
                            }}
                            registerPadHandle={registerPadHandle}
                            onDraftChange={onDraftChange}
                            topFraction={(pg.pdfHeight - (zone.pdfY + zone.pdfH)) / pg.pdfHeight}
                          />
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>

              {error && (
                <div className="p-4 bg-red-500/10 border border-red-500/30 rounded-2xl flex items-start gap-3 text-sm text-red-300">
                  <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5 text-red-400" /> {error}
                </div>
              )}

              {/* Sticky Apply bar */}
              {!result && (
                <div className="sticky bottom-4 bg-slate-950/90 backdrop-blur-md border border-slate-800 rounded-2xl p-4 flex items-center gap-4 shadow-2xl">
                  <div className="flex-1 text-sm text-slate-300">
                    {zones.length === 0 ? (
                      <span className="text-slate-500">
                        Belum ada kotak — klik halaman untuk mulai
                      </span>
                    ) : (
                      <span>
                        <strong className="text-sky-400">{zones.length}</strong> kotak ·{" "}
                        <strong className="text-emerald-400">{signedCount}</strong> sudah di-TTD
                      </span>
                    )}
                  </div>
                  <Button
                    onClick={handleApply}
                    disabled={signedCount === 0 || isProcessing}
                    className="bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white gap-2 px-6 py-2.5 rounded-xl shadow-lg shadow-sky-600/25 whitespace-nowrap"
                  >
                    {isProcessing ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" /> Menerapkan...
                      </>
                    ) : (
                      <>
                        <PenLine className="w-4 h-4" /> Apply & Download
                      </>
                    )}
                  </Button>
                </div>
              )}
            </>
          )}

          {/* Result */}
          {result && (
            <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-6 backdrop-blur">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-500/20 flex items-center justify-center text-emerald-400">
                    <CheckCircle2 className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="font-semibold text-slate-100">{result.fileName}</h3>
                    <p className="text-xs text-slate-400">
                      {signedCount} tanda tangan berhasil ditanam
                    </p>
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    onClick={handleReset}
                    className="border-slate-700 hover:bg-slate-800 text-slate-300 gap-1.5"
                  >
                    <RotateCcw className="w-4 h-4" /> Dokumen Baru
                  </Button>
                  <Button
                    onClick={() => downloadBlob(result.data, result.fileName)}
                    className="bg-emerald-600 hover:bg-emerald-500 text-white gap-2 font-medium px-5 shadow-lg shadow-emerald-600/25"
                  >
                    <Download className="w-4 h-4" /> Download PDF
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      }
    />
  );
}
