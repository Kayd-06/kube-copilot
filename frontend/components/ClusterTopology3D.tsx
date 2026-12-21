"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { AnomalyScore, PodSummary, WorkloadDisruption } from "@/lib/types";
import { Compass, Maximize2, Pause, Play, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";

type ClusterNode = {
  key: string;
  name: string;
  namespace: string;
  pod: PodSummary;
  anomaly: AnomalyScore | null;
  isUnhealthy: boolean;
  isFlagged: boolean;
  severity: "critical" | "warning" | "image" | "anomaly" | "healthy";
  height: number;
  x: number;
  z: number;
  matchesFilter: boolean;
};

type NamespacePad = {
  namespace: string;
  cx: number;
  cz: number;
  halfW: number;
  halfD: number;
  hasAlert: boolean;
  podCount: number;
  alertCount: number;
};

type Vec3 = { x: number; y: number; z: number };
type Proj = { sx: number; sy: number; depth: number; scale: number };

const SEVERITY_COLORS: Record<
  ClusterNode["severity"],
  { top: string; left: string; right: string; glow: string; label: string }
> = {
  critical: {
    top: "#fb7185",
    left: "#e11d48",
    right: "#9f1239",
    glow: "rgba(244, 63, 94, 0.55)",
    label: "Crash / Error",
  },
  image: {
    top: "#a78bfa",
    left: "#7c3aed",
    right: "#5b21b6",
    glow: "rgba(139, 92, 246, 0.5)",
    label: "ImagePull",
  },
  warning: {
    top: "#fbbf24",
    left: "#d97706",
    right: "#92400e",
    glow: "rgba(245, 158, 11, 0.5)",
    label: "OOM / Pending",
  },
  anomaly: {
    top: "#fb923c",
    left: "#ea580c",
    right: "#9a3412",
    glow: "rgba(249, 115, 22, 0.45)",
    label: "Anomaly Flagged",
  },
  healthy: {
    top: "#34d399",
    left: "#059669",
    right: "#065f46",
    glow: "rgba(16, 185, 129, 0.35)",
    label: "Healthy / low score",
  },
};

// "atlas" = calm slate used for healthy pods so alerts stand out; "vivid" = green.
const HEALTHY_PALETTE: "atlas" | "vivid" = "atlas";
const HEALTHY_ATLAS = { top: "#b4c0d1", left: "#8b9bb1", right: "#6b7c95" };
const POD_HALF = 0.42;
const POD_SPACING = 1.32;

function classifyNode(pod: PodSummary | undefined, anomaly: AnomalyScore | undefined): {
  severity: ClusterNode["severity"];
  height: number;
} {
  if (pod) {
    const r = (pod.reason || pod.phase || "").toLowerCase();
    if (r.includes("image") || r.includes("pull")) return { severity: "image", height: 1.7 };
    if (r.includes("oom") || r.includes("pending") || r.includes("schedul"))
      return { severity: "warning", height: 1.8 };
    if (r.includes("crash") || r.includes("error") || r.includes("fail"))
      return { severity: "critical", height: 2.05 };
    return { severity: "warning", height: 1.6 };
  }
  if (anomaly?.is_anomaly) {
    const h = 1.15 + Math.max(0, Math.min(1, anomaly.score)) * 0.8;
    return { severity: "anomaly", height: h };
  }
  return { severity: "healthy", height: 0.62 };
}

function podFromAnomaly(item: AnomalyScore): PodSummary {
  const last = item.series[item.series.length - 1];
  return {
    name: item.name,
    namespace: item.namespace,
    phase: "Running",
    reason: item.is_anomaly ? "Anomaly" : null,
    message: null,
    restart_count: last ? Math.round(last.restarts) : 0,
    ready: !item.is_anomaly,
    created_at: null,
    node: null,
    qos_class: null,
    containers: [],
  };
}

export function ClusterTopology3D({
  pods,
  anomalies,
  disruptions,
  selectedKey,
  activeNamespace,
  searchQuery,
  onSelectPod,
}: {
  pods: PodSummary[];
  anomalies: AnomalyScore[];
  disruptions: WorkloadDisruption[];
  selectedKey: string | null;
  activeNamespace: string;
  searchQuery: string;
  onSelectPod: (pod: PodSummary) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [autoOrbit, setAutoOrbit] = useState(true);
  const [hovered, setHovered] = useState<{
    node: ClusterNode;
    x: number;
    y: number;
  } | null>(null);

  // Camera state stored in refs for 60fps animation without React re-renders.
  // zoom is a multiplier on the fitted zoom (1 = scene fits the stage).
  const camRef = useRef({
    yaw: 0.62,
    pitch: 0.6,
    targetYaw: 0.62,
    targetPitch: 0.6,
    zoom: 1.0,
    targetZoom: 1.0,
  });
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
  }>({ active: false, moved: false, startX: 0, startY: 0, lastX: 0, lastY: 0 });

  // Screen-space hit boxes updated each frame for accurate hover/click picking
  const hitBoxesRef = useRef<
    { node: ClusterNode; sx: number; sy: number; r: number; depth: number }[]
  >([]);

  const { nodes, pads } = useMemo(() => {
    const podMap = new Map<string, PodSummary>();
    for (const p of pods) podMap.set(p.namespace + "/" + p.name, p);

    const anomMap = new Map<string, AnomalyScore>();
    for (const a of anomalies) anomMap.set(a.namespace + "/" + a.name, a);

    const keys = Array.from(new Set([...podMap.keys(), ...anomMap.keys()])).sort();
    const byNs = new Map<string, string[]>();
    for (const k of keys) {
      const ns = k.split("/")[0];
      if (!byNs.has(ns)) byNs.set(ns, []);
      byNs.get(ns)!.push(k);
    }

    const nsList = Array.from(byNs.keys()).sort((a, b) => {
      const aHas = byNs.get(a)!.some((k) => podMap.has(k)) ? 0 : 1;
      const bHas = byNs.get(b)!.some((k) => podMap.has(k)) ? 0 : 1;
      if (aHas !== bHas) return aHas - bHas;
      return a.localeCompare(b);
    });

    // Lay each namespace out as a grid of pods, then shelf-pack the platforms
    // into rows so platforms of different sizes sit apart without overlapping.
    type Local = { ns: string; halfW: number; halfD: number; cols: number; keys: string[] };
    const locals: Local[] = nsList.map((ns) => {
      const nsKeys = byNs.get(ns)!;
      const cols = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(nsKeys.length * 1.2))));
      const rows = Math.ceil(nsKeys.length / cols);
      const usedCols = Math.min(cols, nsKeys.length);
      return {
        ns,
        keys: nsKeys,
        cols,
        halfW: ((usedCols - 1) * POD_SPACING) / 2 + POD_HALF + 0.62,
        halfD: ((rows - 1) * POD_SPACING) / 2 + POD_HALF + 0.62,
      };
    });

    const gap = 1.5;
    const totalArea = locals.reduce((s, l) => s + (2 * l.halfW + gap) * (2 * l.halfD + gap), 0);
    const targetRowW = Math.max(
      ...locals.map((l) => 2 * l.halfW + gap),
      Math.sqrt(totalArea) * 1.45,
    );
    const placed: { l: Local; cx: number; cz: number }[] = [];
    let rowX = 0;
    let rowZ = 0;
    let rowDepth = 0;
    let rowStart = 0;
    const finishRow = () => {
      const rowW = rowX - gap;
      for (let i = rowStart; i < placed.length; i++) placed[i].cx -= rowW / 2;
    };
    for (const l of locals) {
      const w = 2 * l.halfW;
      if (rowX > 0 && rowX + w > targetRowW) {
        finishRow();
        rowZ += rowDepth + gap;
        rowX = 0;
        rowDepth = 0;
        rowStart = placed.length;
      }
      placed.push({ l, cx: rowX + l.halfW, cz: rowZ + l.halfD });
      rowX += w + gap;
      rowDepth = Math.max(rowDepth, 2 * l.halfD);
    }
    if (placed.length) finishRow();
    const maxZ = rowZ + rowDepth;
    for (const p of placed) p.cz -= maxZ / 2;

    const outNodes: ClusterNode[] = [];
    const outPads: NamespacePad[] = [];
    const q = searchQuery.trim().toLowerCase();

    for (const { l, cx, cz } of placed) {
      const ns = l.ns;
      const rows = Math.ceil(l.keys.length / l.cols);
      let alertCount = 0;
      l.keys.forEach((k, i) => {
        const p = podMap.get(k);
        const a = anomMap.get(k);
        const { severity, height } = classifyNode(p, a);
        if (p || a?.is_anomaly) alertCount++;

        const row = Math.floor(i / l.cols);
        const inRow = Math.min(l.cols, l.keys.length - row * l.cols);
        const col = i % l.cols;
        const lx = (col - (inRow - 1) / 2) * POD_SPACING;
        const lz = (row - (rows - 1) / 2) * POD_SPACING;

        const podObj = p || podFromAnomaly(a!);
        const matchesNs = activeNamespace === "all" || ns === activeNamespace;
        const matchesSearch =
          !q ||
          k.toLowerCase().includes(q) ||
          (podObj.reason || "").toLowerCase().includes(q);

        outNodes.push({
          key: k,
          name: podObj.name,
          namespace: ns,
          pod: podObj,
          anomaly: a ?? null,
          isUnhealthy: Boolean(p),
          isFlagged: Boolean(a?.is_anomaly),
          severity,
          height,
          x: cx + lx,
          z: cz + lz,
          matchesFilter: matchesNs && matchesSearch,
        });
      });

      outPads.push({
        namespace: ns,
        cx,
        cz,
        halfW: l.halfW,
        halfD: l.halfD,
        hasAlert: alertCount > 0,
        podCount: l.keys.length,
        alertCount,
      });
    }

    return { nodes: outNodes, pads: outPads };
  }, [pods, anomalies, activeNamespace, searchQuery]);

  // Respect prefers-reduced-motion
  const reducedMotionRef = useRef(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotionRef.current = mq.matches;
    if (mq.matches) setAutoOrbit(false);
    const onChange = (e: MediaQueryListEvent) => {
      reducedMotionRef.current = e.matches;
      if (e.matches) setAutoOrbit(false);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    let width = 800;
    let height = 420;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      const rect = container.getBoundingClientRect();
      width = Math.max(300, Math.floor(rect.width));
      height = Math.max(180, Math.floor(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = width + "px";
      canvas.style.height = height + "px";
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const CAM_DIST = 34;

    const projectRaw = (v: Vec3, yaw: number, pitch: number, zoom: number): Proj => {
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      const cp = Math.cos(pitch);
      const sp = Math.sin(pitch);
      const rx = v.x * cy - v.z * sy;
      const rz = v.x * sy + v.z * cy;
      const ry = v.y * cp - rz * sp;
      const rz2 = v.y * sp + rz * cp;
      const scale = ((Math.min(width, height) * 1.5) / Math.max(4, CAM_DIST - rz2)) * zoom;
      return { sx: rx * scale, sy: -ry * scale, depth: rz2, scale };
    };

    // Fit the whole scene (platforms + label band above them) into the stage.
    const computeFit = (yaw: number, pitch: number) => {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      const add = (v: Vec3) => {
        const p = projectRaw(v, yaw, pitch, 1);
        minX = Math.min(minX, p.sx);
        maxX = Math.max(maxX, p.sx);
        minY = Math.min(minY, p.sy);
        maxY = Math.max(maxY, p.sy);
      };
      for (const pad of pads) {
        for (const sx of [-1, 1])
          for (const sz of [-1, 1]) {
            add({ x: pad.cx + sx * pad.halfW, y: 0, z: pad.cz + sz * pad.halfD });
            add({ x: pad.cx + sx * pad.halfW, y: 3.3, z: pad.cz + sz * pad.halfD });
          }
      }
      if (!pads.length) return { zoom: 1, ox: 0, oy: 0 };
      const padPx = 34;
      const zoom = Math.min(
        (width - padPx * 2) / Math.max(1, maxX - minX),
        (height - padPx * 2) / Math.max(1, maxY - minY),
      );
      return {
        zoom: Math.max(0.2, Math.min(zoom, 2.2)),
        ox: -(minX + maxX) / 2,
        oy: -(minY + maxY) / 2,
      };
    };

    const drawQuad = (pts: Proj[], fill: string, stroke?: string, lineWidth = 1) => {
      ctx.beginPath();
      ctx.moveTo(pts[0].sx, pts[0].sy);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].sx, pts[i].sy);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lineWidth;
        ctx.stroke();
      }
    };

    let project: (v: Vec3) => Proj = () => ({ sx: 0, sy: 0, depth: 0, scale: 1 });

    const drawPrism = (
      cx: number,
      cz: number,
      half: number,
      y0: number,
      y1: number,
      colors: { top: string; left: string; right: string },
      alpha: number,
      outline: string | null,
    ) => {
      const b0 = project({ x: cx - half, y: y0, z: cz - half });
      const b1 = project({ x: cx + half, y: y0, z: cz - half });
      const b2 = project({ x: cx + half, y: y0, z: cz + half });
      const b3 = project({ x: cx - half, y: y0, z: cz + half });
      const t0 = project({ x: cx - half, y: y1, z: cz - half });
      const t1 = project({ x: cx + half, y: y1, z: cz - half });
      const t2 = project({ x: cx + half, y: y1, z: cz + half });
      const t3 = project({ x: cx - half, y: y1, z: cz + half });

      ctx.save();
      ctx.globalAlpha = alpha;
      const faces = [
        { pts: [b0, b1, t1, t0], depth: (b0.depth + b1.depth) / 2, color: colors.left },
        { pts: [b1, b2, t2, t1], depth: (b1.depth + b2.depth) / 2, color: colors.right },
        { pts: [b2, b3, t3, t2], depth: (b2.depth + b3.depth) / 2, color: colors.left },
        { pts: [b3, b0, t0, t3], depth: (b3.depth + b0.depth) / 2, color: colors.right },
      ].sort((a, b) => a.depth - b.depth);

      const strokeCol = outline ?? "rgba(20, 21, 24, 0.18)";
      const strokeW = outline ? 2 : 0.75;
      for (let i = 2; i < 4; i++) drawQuad(faces[i].pts, faces[i].color, strokeCol, strokeW);
      drawQuad([t0, t1, t2, t3], colors.top, strokeCol, strokeW);
      ctx.restore();
      return {
        topCenter: project({ x: cx, y: y1, z: cz }),
        baseCenter: project({ x: cx, y: y0, z: cz }),
      };
    };

    const roundRect = (x: number, y: number, w: number, h: number, r: number) => {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
    };

    const render = (now: number) => {
      const t = now * 0.001;
      const cam = camRef.current;

      if (autoOrbit && !dragRef.current.active && !reducedMotionRef.current) {
        cam.targetYaw += 0.0011;
      }
      cam.yaw += (cam.targetYaw - cam.yaw) * 0.1;
      cam.pitch += (cam.targetPitch - cam.pitch) * 0.1;
      cam.zoom += (cam.targetZoom - cam.zoom) * 0.12;

      const fit = computeFit(cam.yaw, cam.pitch);
      const z = fit.zoom * cam.zoom;
      project = (v: Vec3) => {
        const p = projectRaw(v, cam.yaw, cam.pitch, z);
        return { ...p, sx: p.sx + width / 2 + fit.ox * z, sy: p.sy + height / 2 + fit.oy * z };
      };

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      // Soft light stage that matches the light workbench theme
      const bgGrad = ctx.createRadialGradient(
        width * 0.5,
        height * 0.4,
        20,
        width * 0.5,
        height * 0.5,
        Math.max(width, height) * 0.8,
      );
      bgGrad.addColorStop(0, "#fbfbf9");
      bgGrad.addColorStop(1, "#e9ebe5");
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      // Floor grid, sized to the scene
      let extent = 6;
      for (const pad of pads) {
        extent = Math.max(
          extent,
          Math.abs(pad.cx) + pad.halfW + 1.5,
          Math.abs(pad.cz) + pad.halfD + 1.5,
        );
      }
      const step = extent > 12 ? 2 : 1;
      ctx.strokeStyle = "rgba(71, 85, 105, 0.10)";
      ctx.lineWidth = 1;
      for (let g = -Math.ceil(extent / step) * step; g <= extent; g += step) {
        const a = project({ x: g, y: 0, z: -extent });
        const b = project({ x: g, y: 0, z: extent });
        ctx.beginPath();
        ctx.moveTo(a.sx, a.sy);
        ctx.lineTo(b.sx, b.sy);
        ctx.stroke();
        const c = project({ x: -extent, y: 0, z: g });
        const d = project({ x: extent, y: 0, z: g });
        ctx.beginPath();
        ctx.moveTo(c.sx, c.sy);
        ctx.lineTo(d.sx, d.sy);
        ctx.stroke();
      }

      // Namespace platforms (sorted back-to-front), drawn as thin slabs
      const sortedPads = [...pads]
        .map((p) => ({ pad: p, depth: project({ x: p.cx, y: 0, z: p.cz }).depth }))
        .sort((a, b) => a.depth - b.depth);

      const corners = (pad: NamespacePad, y: number) => [
        project({ x: pad.cx - pad.halfW, y, z: pad.cz - pad.halfD }),
        project({ x: pad.cx + pad.halfW, y, z: pad.cz - pad.halfD }),
        project({ x: pad.cx + pad.halfW, y, z: pad.cz + pad.halfD }),
        project({ x: pad.cx - pad.halfW, y, z: pad.cz + pad.halfD }),
      ];

      for (const { pad } of sortedPads) {
        const isActiveNs = activeNamespace === "all" || activeNamespace === pad.namespace;
        const top = corners(pad, 0.0);
        const bot = corners(pad, -0.22);
        ctx.save();
        ctx.globalAlpha = isActiveNs ? 1 : 0.45;
        ctx.save();
        ctx.shadowColor = "rgba(30, 41, 59, 0.16)";
        ctx.shadowBlur = 18;
        ctx.shadowOffsetY = 8;
        drawQuad(bot, "#d9dcd5");
        ctx.restore();
        for (let i = 0; i < 4; i++) {
          const j = (i + 1) % 4;
          drawQuad([top[i], top[j], bot[j], bot[i]], i % 2 === 0 ? "#d3d7cf" : "#c3c8bd");
        }
        drawQuad(
          top,
          pad.hasAlert ? "#ffffff" : "#f7f8f5",
          pad.hasAlert && isActiveNs ? "rgba(225, 29, 72, 0.30)" : "rgba(71, 85, 105, 0.24)",
          1.2,
        );
        ctx.restore();
      }

      // Pod blocks sorted back-to-front
      const sortedNodes = [...nodes]
        .map((node) => ({ node, depth: project({ x: node.x, y: 0.4, z: node.z }).depth }))
        .sort((a, b) => a.depth - b.depth);

      const newHitBoxes: { node: ClusterNode; sx: number; sy: number; r: number; depth: number }[] =
        [];

      for (const { node, depth } of sortedNodes) {
        const isSelected = node.key === selectedKey;
        const isHovered = hovered?.node.key === node.key;
        const base = SEVERITY_COLORS[node.severity];
        const colors =
          node.severity === "healthy" && HEALTHY_PALETTE === "atlas"
            ? { ...base, ...HEALTHY_ATLAS }
            : base;
        const alpha = node.matchesFilter ? 1 : 0.25;

        if (node.isUnhealthy && node.matchesFilter) {
          const phase = (t * 0.65) % 1;
          const ringR = reducedMotionRef.current ? 0.72 : 0.58 + phase * 0.4;
          const ringAlpha = reducedMotionRef.current ? 0.45 : (1 - phase) * 0.7;
          const baseP = project({ x: node.x, y: 0.01, z: node.z });
          ctx.beginPath();
          ctx.ellipse(baseP.sx, baseP.sy, ringR * baseP.scale, ringR * baseP.scale * 0.5, 0, 0, Math.PI * 2);
          ctx.strokeStyle = colors.left;
          ctx.globalAlpha = ringAlpha;
          ctx.lineWidth = 1.6;
          ctx.stroke();
          ctx.globalAlpha = 1;
        }

        // contact shadow
        const sh = project({ x: node.x, y: 0.005, z: node.z });
        ctx.save();
        ctx.globalAlpha = 0.14 * alpha;
        ctx.beginPath();
        ctx.ellipse(sh.sx + 3, sh.sy + 3, POD_HALF * 1.35 * sh.scale, POD_HALF * 0.75 * sh.scale, 0, 0, Math.PI * 2);
        ctx.fillStyle = "#1e293b";
        ctx.fill();
        ctx.restore();

        const lift = isHovered || isSelected ? 0.16 : 0;
        const res = drawPrism(
          node.x,
          node.z,
          POD_HALF,
          0.0 + lift,
          node.height + lift,
          colors,
          alpha,
          isSelected ? "#141518" : isHovered ? "#334155" : null,
        );

        if (isSelected) {
          ctx.font = "600 12px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          const shortName = node.name.length > 30 ? node.name.slice(0, 28) + "…" : node.name;
          const tw = ctx.measureText(shortName).width + 16;
          const lx = Math.min(Math.max(res.topCenter.sx, tw / 2 + 6), width - tw / 2 - 6);
          // Keep the label inside the canvas when the pod is near the top edge.
          const ly = Math.max(res.topCenter.sy - 20, 17);
          roundRect(lx - tw / 2, ly - 11, tw, 22, 6);
          ctx.fillStyle = "#141518";
          ctx.fill();
          ctx.fillStyle = "#ffffff";
          ctx.fillText(shortName, lx, ly);
        }

        newHitBoxes.push({
          node,
          sx: (res.topCenter.sx + res.baseCenter.sx) * 0.5,
          sy: (res.topCenter.sy + res.baseCenter.sy) * 0.5,
          r: Math.max(16, res.topCenter.scale * 0.62),
          depth,
        });
      }
      hitBoxesRef.current = newHitBoxes;

      // Namespace labels: HTML-free pills placed in screen space so they never
      // cover a block, a platform or each other. Each label starts just beyond
      // its platform's outer edge (away from the scene centre) and is nudged
      // outward until it is clear.
      type Rect = { x0: number; y0: number; x1: number; y1: number };
      const obstacles: Rect[] = [];
      for (const pad of pads) {
        const cs = [
          project({ x: pad.cx - pad.halfW, y: -0.22, z: pad.cz - pad.halfD }),
          project({ x: pad.cx + pad.halfW, y: -0.22, z: pad.cz - pad.halfD }),
          project({ x: pad.cx + pad.halfW, y: -0.22, z: pad.cz + pad.halfD }),
          project({ x: pad.cx - pad.halfW, y: -0.22, z: pad.cz + pad.halfD }),
          project({ x: pad.cx - pad.halfW, y: 0, z: pad.cz - pad.halfD }),
          project({ x: pad.cx + pad.halfW, y: 0, z: pad.cz - pad.halfD }),
          project({ x: pad.cx + pad.halfW, y: 0, z: pad.cz + pad.halfD }),
          project({ x: pad.cx - pad.halfW, y: 0, z: pad.cz + pad.halfD }),
        ];
        obstacles.push({
          x0: Math.min(...cs.map((c) => c.sx)) - 3,
          x1: Math.max(...cs.map((c) => c.sx)) + 3,
          y0: Math.min(...cs.map((c) => c.sy)) - 3,
          y1: Math.max(...cs.map((c) => c.sy)) + 3,
        });
      }
      for (const n of nodes) {
        const b = project({ x: n.x, y: 0, z: n.z });
        const tp = project({ x: n.x, y: n.height, z: n.z });
        const hw = POD_HALF * 1.45 * b.scale;
        obstacles.push({ x0: b.sx - hw, x1: b.sx + hw, y0: tp.sy - 4, y1: b.sy + hw * 0.5 + 3 });
      }

      const labelFont = "600 12.5px ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
      const countFont = "500 11.5px ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
      const LH = 24;
      type Lbl = {
        pad: NamespacePad;
        x: number;
        y: number;
        w: number;
        dx: number;
        dy: number;
        ax: number;
        ay: number;
      };
      const sceneC = project({ x: 0, y: 0, z: 0 });
      const labels: Lbl[] = [];
      ctx.font = labelFont;
      for (const pad of pads) {
        const c = project({ x: pad.cx, y: 0, z: pad.cz });
        // outermost platform corner in the direction away from the scene centre
        let vx = c.sx - sceneC.sx;
        let vy = c.sy - sceneC.sy;
        const vl = Math.hypot(vx, vy);
        if (vl < 8) {
          vx = 0;
          vy = 1;
        } else {
          vx /= vl;
          vy /= vl;
        }
        let best = c;
        let bestDot = -Infinity;
        for (const sx of [-1, 1])
          for (const sz of [-1, 1]) {
            const p = project({ x: pad.cx + sx * pad.halfW, y: -0.1, z: pad.cz + sz * pad.halfD });
            const d = (p.sx - c.sx) * vx + (p.sy - c.sy) * vy;
            if (d > bestDot) {
              bestDot = d;
              best = p;
            }
          }
        const w =
          ctx.measureText(pad.namespace).width +
          ctx.measureText(String(pad.podCount)).width +
          40;
        const reach = (Math.abs(vx) * w) / 2 + (Math.abs(vy) * LH) / 2 + 6;
        labels.push({
          pad,
          x: best.sx + vx * reach,
          y: best.sy + vy * reach,
          w,
          dx: vx,
          dy: vy,
          ax: best.sx,
          ay: best.sy,
        });
      }
      const rectOf = (l: Lbl): Rect => ({
        x0: l.x - l.w / 2,
        x1: l.x + l.w / 2,
        y0: l.y - LH / 2,
        y1: l.y + LH / 2,
      });
      const hits = (a: Rect, b: Rect, m = 3) =>
        a.x0 < b.x1 + m && a.x1 > b.x0 - m && a.y0 < b.y1 + m && a.y1 > b.y0 - m;
      const clampL = (l: Lbl) => {
        l.x = Math.min(Math.max(l.x, l.w / 2 + 6), width - l.w / 2 - 6);
        l.y = Math.min(Math.max(l.y, LH / 2 + 6), height - LH / 2 - 6);
      };
      for (const l of labels) clampL(l);
      for (let iter = 0; iter < 60; iter++) {
        let moved = false;
        for (let i = 0; i < labels.length; i++) {
          const l = labels[i];
          let conflict = obstacles.some((o) => hits(rectOf(l), o));
          for (let j = 0; j < labels.length && !conflict; j++) {
            if (j !== i && hits(rectOf(l), rectOf(labels[j]), 5)) conflict = true;
          }
          if (!conflict) continue;
          moved = true;
          // step outward; if clamped against an edge, slide along it
          const px = l.x;
          const py = l.y;
          l.x += l.dx * 5;
          l.y += l.dy * 5;
          clampL(l);
          if (Math.abs(l.x - px) < 0.5 && Math.abs(l.y - py) < 0.5) {
            l.x += -l.dy * 6;
            l.y += l.dx * 6;
            clampL(l);
          }
        }
        if (!moved) break;
      }

      ctx.textBaseline = "middle";
      for (const l of labels) {
        const isActiveNs = activeNamespace === "all" || activeNamespace === l.pad.namespace;
        // connector from label edge to the platform corner
        const ex = l.x - l.dx * ((Math.abs(l.dx) * l.w) / 2 + (Math.abs(l.dy) * LH) / 2);
        const ey = l.y - l.dy * ((Math.abs(l.dx) * l.w) / 2 + (Math.abs(l.dy) * LH) / 2);
        if (Math.hypot(ex - l.ax, ey - l.ay) > 3) {
          ctx.beginPath();
          ctx.moveTo(ex, ey);
          ctx.lineTo(l.ax, l.ay);
          ctx.strokeStyle = "rgba(71, 85, 105, 0.5)";
          ctx.lineWidth = 1.2;
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(l.ax, l.ay, 2.2, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(71, 85, 105, 0.6)";
          ctx.fill();
        }
        ctx.save();
        ctx.globalAlpha = isActiveNs ? 1 : 0.55;
        ctx.shadowColor = "rgba(15, 23, 42, 0.14)";
        ctx.shadowBlur = 8;
        ctx.shadowOffsetY = 2;
        roundRect(l.x - l.w / 2, l.y - LH / 2, l.w, LH, 12);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
        ctx.shadowColor = "transparent";
        ctx.strokeStyle = "#cfd2ca";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(l.x - l.w / 2 + 12, l.y, 4, 0, Math.PI * 2);
        ctx.fillStyle = l.pad.hasAlert ? "#e11d48" : "#10b981";
        ctx.fill();
        ctx.textAlign = "left";
        ctx.font = labelFont;
        ctx.fillStyle = "#141518";
        ctx.fillText(l.pad.namespace, l.x - l.w / 2 + 21, l.y + 0.5);
        const nameW = ctx.measureText(l.pad.namespace).width;
        ctx.font = countFont;
        ctx.fillStyle = "#5b6272";
        ctx.fillText(String(l.pad.podCount), l.x - l.w / 2 + 21 + nameW + 6, l.y + 0.5);
        ctx.restore();
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [nodes, pads, autoOrbit, selectedKey, activeNamespace, hovered?.node.key]);

  const pickNode = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const boxes = hitBoxesRef.current;
    let best: { node: ClusterNode; dist: number; depth: number } | null = null;
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i];
      const d = Math.hypot(x - b.sx, y - b.sy);
      if (d <= b.r) {
        if (!best || b.depth > best.depth) best = { node: b.node, dist: d, depth: b.depth };
      }
    }
    return best ? { node: best.node, x, y } : null;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current.active) {
      const dx = e.clientX - dragRef.current.lastX;
      const dy = e.clientY - dragRef.current.lastY;
      dragRef.current.lastX = e.clientX;
      dragRef.current.lastY = e.clientY;
      if (Math.hypot(e.clientX - dragRef.current.startX, e.clientY - dragRef.current.startY) > 5) {
        dragRef.current.moved = true;
      }
      camRef.current.targetYaw += dx * 0.008;
      camRef.current.targetPitch = Math.max(
        0.22,
        Math.min(1.28, camRef.current.targetPitch + dy * 0.007),
      );
      setHovered(null);
      return;
    }
    setHovered(pickNode(e.clientX, e.clientY));
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const wasClick = dragRef.current.active && !dragRef.current.moved;
    dragRef.current.active = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (wasClick) {
      const hit = pickNode(e.clientX, e.clientY);
      if (hit) onSelectPod(hit.node.pod);
    }
  };

  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const next = camRef.current.targetZoom * (e.deltaY < 0 ? 1.08 : 0.93);
    camRef.current.targetZoom = Math.max(0.6, Math.min(2.4, next));
  };

  const setPreset = (preset: "iso" | "top" | "front") => {
    const cam = camRef.current;
    cam.targetZoom = 1.0;
    if (preset === "iso") {
      cam.targetYaw = 0.62;
      cam.targetPitch = 0.6;
    } else if (preset === "top") {
      cam.targetYaw = 0.0;
      cam.targetPitch = 1.24;
    } else {
      cam.targetYaw = 0.3;
      cam.targetPitch = 0.26;
    }
  };

  const alertPods = nodes.filter((n) => n.isUnhealthy).length;
  const swatch = (sev: ClusterNode["severity"]) =>
    sev === "healthy" && HEALTHY_PALETTE === "atlas" ? HEALTHY_ATLAS.left : SEVERITY_COLORS[sev].left;

  return (
    <div className="relative flex h-full min-h-[320px] flex-col overflow-hidden rounded-xl border border-[#e4e4dd] bg-[#f7f8f5] text-[#141518] shadow-2xs">
      {/* Top toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e4e4dd] bg-white px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <Compass className="h-4 w-4 shrink-0 text-emerald-600" />
          <span className="text-sm font-semibold text-[#141518]">3D cluster map</span>
          <span className="hidden truncate text-xs text-[#5b6272] sm:inline">
            {nodes.length} pods · {pads.length} namespaces · {alertPods} unhealthy
            <span className="hidden text-[#c4c7be] 2xl:inline">|</span>
            <span className="hidden text-[#5b6272] 2xl:inline">
              drag to rotate · scroll to zoom · click a pod to diagnose
            </span>
          </span>
        </div>

        <div className="flex items-center gap-1">
          {(
            [
              ["iso", "Iso"],
              ["top", "Top"],
              ["front", "Front"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setPreset(key)}
              className="rounded-md px-2 py-1 text-xs font-medium text-[#4e5463] transition hover:bg-[#efefea] hover:text-[#141518]"
              title={label + " view"}
            >
              {label}
            </button>
          ))}
          <span className="mx-1 h-4 w-px bg-[#e4e4dd]" />
          <button
            type="button"
            onClick={() => {
              camRef.current.targetZoom = Math.min(2.4, camRef.current.targetZoom + 0.2);
            }}
            className="rounded-md p-1.5 text-[#4e5463] transition hover:bg-[#efefea] hover:text-[#141518]"
            aria-label="Zoom in"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              camRef.current.targetZoom = Math.max(0.6, camRef.current.targetZoom - 0.2);
            }}
            className="rounded-md p-1.5 text-[#4e5463] transition hover:bg-[#efefea] hover:text-[#141518]"
            aria-label="Zoom out"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setAutoOrbit((v) => !v)}
            className={
              "rounded-md p-1.5 transition hover:bg-[#efefea] " +
              (autoOrbit ? "text-emerald-700" : "text-[#767d8d]")
            }
            aria-label={autoOrbit ? "Pause orbit" : "Resume orbit"}
            title={autoOrbit ? "Pause auto-orbit" : "Resume auto-orbit"}
          >
            {autoOrbit ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={() => setPreset("iso")}
            className="rounded-md p-1.5 text-[#4e5463] transition hover:bg-[#efefea] hover:text-[#141518]"
            aria-label="Reset camera"
            title="Reset camera"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* 3D canvas stage */}
      <div ref={containerRef} className="relative min-h-0 flex-1 select-none">
        <canvas
          ref={canvasRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onWheel={onWheel}
          onPointerLeave={() => {
            dragRef.current.active = false;
            setHovered(null);
          }}
          className={
            "block h-full w-full touch-none " +
            (hovered ? "cursor-pointer" : "cursor-grab active:cursor-grabbing")
          }
        />


        {/* Interaction hint */}
        <div className="pointer-events-none absolute bottom-2.5 left-3 z-10 rounded-md border border-[#dcdcd4] bg-white/90 px-2 py-1 text-[11.5px] font-medium text-[#4e5463] shadow-2xs">
          Drag to rotate · scroll to zoom · click a pod to diagnose
        </div>

        {/* Hover tooltip */}
        {hovered && (
          <div
            className="pointer-events-none absolute z-20 w-max max-w-[300px] rounded-lg border border-[#d0d3cb] bg-white p-3 shadow-lg"
            style={{
              left: Math.min(
                Math.max(12, hovered.x + 16),
                (containerRef.current?.clientWidth || 500) - 312,
              ),
              top: Math.max(12, hovered.y - 24),
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="break-words font-mono text-[13px] font-semibold text-[#141518]">
                {hovered.node.name}
              </span>
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ background: swatch(hovered.node.severity) }}
              />
            </div>
            <p className="mt-0.5 text-xs text-[#5b6272]">
              {hovered.node.namespace}
              {hovered.node.pod.reason
                ? " · " + hovered.node.pod.reason
                : " · " + hovered.node.pod.phase}
            </p>
            <div className="mt-2 flex items-center justify-between border-t border-[#efefea] pt-2 text-xs text-[#4e5463]">
              <span>Restarts: {hovered.node.pod.restart_count}</span>
              {hovered.node.anomaly && <span>Score: {hovered.node.anomaly.score.toFixed(2)}</span>}
            </div>
            {hovered.node.anomaly?.contributing_features?.[0] && (
              <p className="mt-1 truncate text-xs text-amber-700">
                {hovered.node.anomaly.contributing_features[0].name} (z=
                {hovered.node.anomaly.contributing_features[0].zscore.toFixed(1)})
              </p>
            )}
            <p className="mt-1.5 flex items-center gap-1 text-xs font-medium text-emerald-700">
              <Maximize2 className="h-3 w-3" /> Click to diagnose
            </p>
          </div>
        )}
      </div>

      {/* Legend */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-[#e4e4dd] bg-white px-4 py-2 text-xs text-[#4e5463]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          {(["critical", "image", "warning", "anomaly", "healthy"] as const).map((sev) => (
            <span key={sev} className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: swatch(sev) }} />
              {SEVERITY_COLORS[sev].label}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
