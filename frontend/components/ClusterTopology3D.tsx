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
    label: "Healthy / Low Score",
  },
};

function classifyNode(pod: PodSummary | undefined, anomaly: AnomalyScore | undefined): {
  severity: ClusterNode["severity"];
  height: number;
} {
  if (pod) {
    const r = (pod.reason || pod.phase || "").toLowerCase();
    if (r.includes("image") || r.includes("pull")) return { severity: "image", height: 1.55 };
    if (r.includes("oom") || r.includes("pending") || r.includes("schedul"))
      return { severity: "warning", height: 1.65 };
    if (r.includes("crash") || r.includes("error") || r.includes("fail"))
      return { severity: "critical", height: 1.95 };
    return { severity: "warning", height: 1.45 };
  }
  if (anomaly?.is_anomaly) {
    const h = 0.85 + Math.max(0, Math.min(1, anomaly.score)) * 0.85;
    return { severity: "anomaly", height: h };
  }
  return { severity: "healthy", height: 0.55 };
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

  // Camera state stored in refs for 60fps animation without React re-renders
  const camRef = useRef({
    yaw: 0.68,
    pitch: 0.56,
    targetYaw: 0.68,
    targetPitch: 0.56,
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
    for (const p of pods) podMap.set(`${p.namespace}/${p.name}`, p);

    const anomMap = new Map<string, AnomalyScore>();
    for (const a of anomalies) anomMap.set(`${a.namespace}/${a.name}`, a);

    const keys = Array.from(new Set([...podMap.keys(), ...anomMap.keys()])).sort();
    const byNs = new Map<string, string[]>();
    for (const k of keys) {
      const ns = k.split("/")[0];
      if (!byNs.has(ns)) byNs.set(ns, []);
      byNs.get(ns)!.push(k);
    }

    const nsList = Array.from(byNs.keys()).sort((a, b) => {
      // Put namespaces with unhealthy pods first
      const aHas = byNs.get(a)!.some((k) => podMap.has(k)) ? 0 : 1;
      const bHas = byNs.get(b)!.some((k) => podMap.has(k)) ? 0 : 1;
      if (aHas !== bHas) return aHas - bHas;
      return a.localeCompare(b);
    });

    const outNodes: ClusterNode[] = [];
    const outPads: NamespacePad[] = [];

    const nsCount = Math.max(1, nsList.length);
    const ringRadius = nsCount === 1 ? 0 : nsCount === 2 ? 3.2 : 4.2;
    const q = searchQuery.trim().toLowerCase();

    nsList.forEach((ns, idx) => {
      const nsKeys = byNs.get(ns)!;
      const angle = (idx / nsCount) * Math.PI * 2 - Math.PI / 4;
      const cx = nsCount === 1 ? 0 : Math.cos(angle) * ringRadius;
      const cz = nsCount === 1 ? 0 : Math.sin(angle) * ringRadius;

      const cols = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(nsKeys.length))));
      const rows = Math.ceil(nsKeys.length / cols);
      const spacing = 1.05;

      const halfW = ((cols - 1) * spacing) / 2 + 0.75;
      const halfD = ((rows - 1) * spacing) / 2 + 0.75;

      let nsHasAlert = false;
      nsKeys.forEach((k, i) => {
        const p = podMap.get(k);
        const a = anomMap.get(k);
        const { severity, height } = classifyNode(p, a);
        if (p || a?.is_anomaly) nsHasAlert = true;

        const col = i % cols;
        const row = Math.floor(i / cols);
        const lx = (col - (cols - 1) / 2) * spacing;
        const lz = (row - (rows - 1) / 2) * spacing;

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
        halfW,
        halfD,
        hasAlert: nsHasAlert,
      });
    });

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
    let height = 340;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      const rect = container.getBoundingClientRect();
      width = Math.max(300, Math.floor(rect.width));
      height = Math.max(180, Math.floor(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const project = (v: Vec3, yaw: number, pitch: number, zoom: number): Proj => {
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      const cp = Math.cos(pitch);
      const sp = Math.sin(pitch);

      // Rotate Y (yaw)
      const rx = v.x * cy - v.z * sy;
      const rz = v.x * sy + v.z * cy;
      // Rotate X (pitch)
      const ry = v.y * cp - rz * sp;
      const rz2 = v.y * sp + rz * cp;

      const camDist = 20.5 / zoom;
      const fov = Math.min(width, height) * 1.48;
      const denom = Math.max(2, camDist - rz2);
      const scale = fov / denom;
      return {
        sx: width * 0.5 + rx * scale,
        sy: height * 0.58 - (ry - 0.55) * scale,
        depth: rz2,
        scale,
      };
    };

    const drawQuad = (
      pts: Proj[],
      fill: string,
      stroke?: string,
      lineWidth = 1,
    ) => {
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

    const drawPrism = (
      cx: number,
      cz: number,
      half: number,
      y0: number,
      y1: number,
      colors: { top: string; left: string; right: string },
      yaw: number,
      pitch: number,
      zoom: number,
      alpha: number,
      isSelected: boolean,
    ) => {
      const b0 = project({ x: cx - half, y: y0, z: cz - half }, yaw, pitch, zoom);
      const b1 = project({ x: cx + half, y: y0, z: cz - half }, yaw, pitch, zoom);
      const b2 = project({ x: cx + half, y: y0, z: cz + half }, yaw, pitch, zoom);
      const b3 = project({ x: cx - half, y: y0, z: cz + half }, yaw, pitch, zoom);

      const t0 = project({ x: cx - half, y: y1, z: cz - half }, yaw, pitch, zoom);
      const t1 = project({ x: cx + half, y: y1, z: cz - half }, yaw, pitch, zoom);
      const t2 = project({ x: cx + half, y: y1, z: cz + half }, yaw, pitch, zoom);
      const t3 = project({ x: cx - half, y: y1, z: cz + half }, yaw, pitch, zoom);

      ctx.save();
      ctx.globalAlpha = alpha;

      // Collect 4 side faces sorted back-to-front by average depth
      const faces = [
        { pts: [b0, b1, t1, t0], depth: (b0.depth + b1.depth) / 2, color: colors.left },
        { pts: [b1, b2, t2, t1], depth: (b1.depth + b2.depth) / 2, color: colors.right },
        { pts: [b2, b3, t3, t2], depth: (b2.depth + b3.depth) / 2, color: colors.left },
        { pts: [b3, b0, t0, t3], depth: (b3.depth + b0.depth) / 2, color: colors.right },
      ].sort((a, b) => a.depth - b.depth);

      const strokeCol = isSelected ? "rgba(255,255,255,0.92)" : "rgba(14,17,23,0.45)";
      const strokeW = isSelected ? 1.5 : 0.75;

      // Draw only the two front-facing sides (highest depth)
      for (let i = 2; i < 4; i++) {
        drawQuad(faces[i].pts, faces[i].color, strokeCol, strokeW);
      }
      // Top face
      drawQuad([t0, t1, t2, t3], colors.top, strokeCol, strokeW);

      ctx.restore();
      return {
        topCenter: project({ x: cx, y: y1, z: cz }, yaw, pitch, zoom),
        baseCenter: project({ x: cx, y: y0, z: cz }, yaw, pitch, zoom),
      };
    };

    const render = (now: number) => {
      const t = now * 0.001;
      const cam = camRef.current;

      if (autoOrbit && !dragRef.current.active && !reducedMotionRef.current) {
        cam.targetYaw += 0.0022;
      }
      // Smooth spring damping
      cam.yaw += (cam.targetYaw - cam.yaw) * 0.1;
      cam.pitch += (cam.targetPitch - cam.pitch) * 0.1;
      cam.zoom += (cam.targetZoom - cam.zoom) * 0.12;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      // Subtle radial depth vignette on stage
      const bgGrad = ctx.createRadialGradient(
        width * 0.5,
        height * 0.45,
        30,
        width * 0.5,
        height * 0.5,
        Math.max(width, height) * 0.75,
      );
      bgGrad.addColorStop(0, "#151b26");
      bgGrad.addColorStop(1, "#0b0e14");
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      // 1. Draw architectural floor grid
      const gridHalf = 7.5;
      ctx.strokeStyle = "rgba(148, 163, 184, 0.09)";
      ctx.lineWidth = 1;
      for (let g = -gridHalf; g <= gridHalf; g += 1.5) {
        const a = project({ x: g, y: 0, z: -gridHalf }, cam.yaw, cam.pitch, cam.zoom);
        const b = project({ x: g, y: 0, z: gridHalf }, cam.yaw, cam.pitch, cam.zoom);
        ctx.beginPath();
        ctx.moveTo(a.sx, a.sy);
        ctx.lineTo(b.sx, b.sy);
        ctx.stroke();

        const c = project({ x: -gridHalf, y: 0, z: g }, cam.yaw, cam.pitch, cam.zoom);
        const d = project({ x: gridHalf, y: 0, z: g }, cam.yaw, cam.pitch, cam.zoom);
        ctx.beginPath();
        ctx.moveTo(c.sx, c.sy);
        ctx.lineTo(d.sx, d.sy);
        ctx.stroke();
      }

      // 2. Draw Namespace Pads (sorted back-to-front)
      const sortedPads = [...pads]
        .map((p) => ({ pad: p, depth: project({ x: p.cx, y: 0, z: p.cz }, cam.yaw, cam.pitch, cam.zoom).depth }))
        .sort((a, b) => a.depth - b.depth);

      for (const { pad } of sortedPads) {
        const p0 = project({ x: pad.cx - pad.halfW, y: 0.02, z: pad.cz - pad.halfD }, cam.yaw, cam.pitch, cam.zoom);
        const p1 = project({ x: pad.cx + pad.halfW, y: 0.02, z: pad.cz - pad.halfD }, cam.yaw, cam.pitch, cam.zoom);
        const p2 = project({ x: pad.cx + pad.halfW, y: 0.02, z: pad.cz + pad.halfD }, cam.yaw, cam.pitch, cam.zoom);
        const p3 = project({ x: pad.cx - pad.halfW, y: 0.02, z: pad.cz + pad.halfD }, cam.yaw, cam.pitch, cam.zoom);

        const isActiveNs = activeNamespace === "all" || activeNamespace === pad.namespace;
        drawQuad(
          [p0, p1, p2, p3],
          pad.hasAlert
            ? isActiveNs
              ? "rgba(244, 63, 94, 0.08)"
              : "rgba(30, 41, 59, 0.25)"
            : "rgba(30, 41, 59, 0.42)",
          pad.hasAlert && isActiveNs
            ? "rgba(251, 113, 133, 0.35)"
            : "rgba(148, 163, 184, 0.2)",
          1,
        );

        // Namespace label anchored to front-most corner
        const labelPos = project(
          { x: pad.cx, y: 0.03, z: pad.cz + pad.halfD + 0.35 },
          cam.yaw,
          cam.pitch,
          cam.zoom,
        );
        ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "center";
        const nsTw = ctx.measureText(pad.namespace).width + 10;
        ctx.fillStyle = "rgba(11, 14, 20, 0.78)";
        ctx.beginPath();
        ctx.roundRect(labelPos.sx - nsTw / 2, labelPos.sy - 10, nsTw, 15, 3);
        ctx.fill();
        ctx.fillStyle = isActiveNs ? "rgba(226, 232, 240, 0.9)" : "rgba(148, 163, 184, 0.4)";
        ctx.fillText(pad.namespace, labelPos.sx, labelPos.sy + 1);
      }

      // 3. Central Control Plane Core Beacon (when >1 namespace)
      const corePos = project({ x: 0, y: 0.45, z: 0 }, cam.yaw, cam.pitch, cam.zoom);
      if (pads.length > 1) {
        drawPrism(
          0,
          0,
          0.34,
          0.02,
          0.55,
          { top: "#60a5fa", left: "#2563eb", right: "#1d4ed8" },
          cam.yaw,
          cam.pitch,
          cam.zoom,
          0.95,
          false,
        );
      }

      // 4. Curved 3D telemetry arcs from unhealthy/disrupted pods to Control Plane
      const pulsePhase = reducedMotionRef.current ? 0.5 : (t * 0.55) % 1;
      for (const n of nodes) {
        if (!n.isUnhealthy || !n.matchesFilter || pads.length <= 1) continue;
        const start = project({ x: n.x, y: n.height, z: n.z }, cam.yaw, cam.pitch, cam.zoom);
        const mid = project(
          { x: n.x * 0.5, y: Math.max(n.height, 1.8) + 1.1, z: n.z * 0.5 },
          cam.yaw,
          cam.pitch,
          cam.zoom,
        );
        ctx.beginPath();
        ctx.moveTo(start.sx, start.sy);
        ctx.quadraticCurveTo(mid.sx, mid.sy, corePos.sx, corePos.sy);
        ctx.strokeStyle = SEVERITY_COLORS[n.severity].glow;
        ctx.lineWidth = 1.2;
        ctx.stroke();

        // Traveling signal dot along arc
        const u = pulsePhase;
        const inv = 1 - u;
        const px = inv * inv * start.sx + 2 * inv * u * mid.sx + u * u * corePos.sx;
        const py = inv * inv * start.sy + 2 * inv * u * mid.sy + u * u * corePos.sy;
        ctx.beginPath();
        ctx.arc(px, py, 2.5, 0, Math.PI * 2);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
      }

      // 5. Draw Pod Monoliths sorted back-to-front
      const sortedNodes = [...nodes]
        .map((node) => ({
          node,
          depth: project({ x: node.x, y: 0.4, z: node.z }, cam.yaw, cam.pitch, cam.zoom).depth,
        }))
        .sort((a, b) => a.depth - b.depth);

      const newHitBoxes: { node: ClusterNode; sx: number; sy: number; r: number; depth: number }[] = [];

      for (const { node, depth } of sortedNodes) {
        const isSelected = node.key === selectedKey;
        const isHovered = hovered?.node.key === node.key;
        const colors = SEVERITY_COLORS[node.severity];
        const alpha = node.matchesFilter ? 1 : 0.22;

        // Subtle pulse ring under unhealthy pods
        if (node.isUnhealthy && node.matchesFilter) {
          const ringR = reducedMotionRef.current ? 0.52 : 0.36 + ((t * 0.65) % 1) * 0.42;
          const ringAlpha = reducedMotionRef.current ? 0.35 : (1 - ((t * 0.65) % 1)) * 0.55;
          const baseP = project({ x: node.x, y: 0.04, z: node.z }, cam.yaw, cam.pitch, cam.zoom);
          ctx.beginPath();
          ctx.ellipse(
            baseP.sx,
            baseP.sy,
            ringR * baseP.scale * 0.9,
            ringR * baseP.scale * 0.45,
            0,
            0,
            Math.PI * 2,
          );
          ctx.strokeStyle = colors.top;
          ctx.globalAlpha = ringAlpha;
          ctx.lineWidth = 1.4;
          ctx.stroke();
          ctx.globalAlpha = 1;
        }

        const lift = isHovered || isSelected ? 0.14 : 0;
        const res = drawPrism(
          node.x,
          node.z,
          isSelected ? 0.28 : 0.24,
          0.03 + lift,
          node.height + lift,
          colors,
          cam.yaw,
          cam.pitch,
          cam.zoom,
          alpha,
          isSelected || isHovered,
        );

        // Selection floating label
        if (isSelected) {
          ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.textAlign = "center";
          const shortName = node.name.length > 22 ? node.name.slice(0, 20) + "…" : node.name;
          const tw = ctx.measureText(shortName).width + 12;
          const lx = res.topCenter.sx;
          const ly = res.topCenter.sy - 18;
          ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
          ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(lx - tw / 2, ly - 11, tw, 18, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = "#ffffff";
          ctx.fillText(shortName, lx, ly + 1);
        }

        newHitBoxes.push({
          node,
          sx: (res.topCenter.sx + res.baseCenter.sx) * 0.5,
          sy: (res.topCenter.sy + res.baseCenter.sy) * 0.5,
          r: Math.max(14, res.topCenter.scale * 0.48),
          depth,
        });
      }

      hitBoxesRef.current = newHitBoxes;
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
    // Check front-most first
    const boxes = hitBoxesRef.current;
    let best: { node: ClusterNode; dist: number; depth: number } | null = null;
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i];
      const dx = x - b.sx;
      const dy = y - b.sy;
      const d = Math.hypot(dx, dy);
      if (d <= b.r) {
        if (!best || b.depth > best.depth) {
          best = { node: b.node, dist: d, depth: b.depth };
        }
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
        0.18,
        Math.min(1.28, camRef.current.targetPitch + dy * 0.007),
      );
      setHovered(null);
      return;
    }
    const hit = pickNode(e.clientX, e.clientY);
    setHovered(hit);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const wasClick = dragRef.current.active && !dragRef.current.moved;
    dragRef.current.active = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (wasClick) {
      const hit = pickNode(e.clientX, e.clientY);
      if (hit) {
        onSelectPod(hit.node.pod);
      }
    }
  };

  const setPreset = (preset: "iso" | "top" | "front") => {
    if (preset === "iso") {
      camRef.current.targetYaw = 0.68;
      camRef.current.targetPitch = 0.56;
      camRef.current.targetZoom = 1.0;
    } else if (preset === "top") {
      camRef.current.targetYaw = 0.0;
      camRef.current.targetPitch = 1.24;
      camRef.current.targetZoom = 1.05;
    } else {
      camRef.current.targetYaw = 0.3;
      camRef.current.targetPitch = 0.24;
      camRef.current.targetZoom = 1.05;
    }
  };

  return (
    <div className="relative flex h-full min-h-[300px] flex-col overflow-hidden rounded-xl border border-[#252d3d] bg-[#0e1117] text-slate-100">
      {/* Top HUD Bar */}
      <div className="flex items-center justify-between gap-2 border-b border-white/8 bg-[#121722]/90 px-3.5 py-2">
        <div className="flex items-center gap-2">
          <Compass className="h-3.5 w-3.5 text-emerald-400" />
          <span className="font-mono text-[11px] font-medium uppercase tracking-wider text-slate-200">
            3D Cluster Topology
          </span>
          <span className="hidden truncate rounded bg-white/6 px-1.5 py-0.5 font-mono text-[10px] text-slate-400 xl:inline">
            {nodes.length} pods · {pads.length} namespaces · drag to orbit · click pod to diagnose
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setPreset("iso")}
            className="rounded px-2 py-1 font-mono text-[10px] text-slate-300 transition hover:bg-white/10 hover:text-white"
            title="Isometric view"
          >
            Iso
          </button>
          <button
            type="button"
            onClick={() => setPreset("top")}
            className="rounded px-2 py-1 font-mono text-[10px] text-slate-300 transition hover:bg-white/10 hover:text-white"
            title="Top-down view"
          >
            Top
          </button>
          <button
            type="button"
            onClick={() => setPreset("front")}
            className="rounded px-2 py-1 font-mono text-[10px] text-slate-300 transition hover:bg-white/10 hover:text-white"
            title="Low-angle view"
          >
            Front
          </button>
          <span className="mx-1 h-3.5 w-px bg-white/10" />
          <button
            type="button"
            onClick={() => {
              camRef.current.targetZoom = Math.min(1.6, camRef.current.targetZoom + 0.15);
            }}
            className="rounded p-1 text-slate-300 transition hover:bg-white/10 hover:text-white"
            aria-label="Zoom in"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              camRef.current.targetZoom = Math.max(0.7, camRef.current.targetZoom - 0.15);
            }}
            className="rounded p-1 text-slate-300 transition hover:bg-white/10 hover:text-white"
            aria-label="Zoom out"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setAutoOrbit((v) => !v)}
            className={`rounded p-1 transition hover:bg-white/10 ${
              autoOrbit ? "text-emerald-400" : "text-slate-400"
            }`}
            aria-label={autoOrbit ? "Pause orbit" : "Resume orbit"}
            title={autoOrbit ? "Pause auto-orbit" : "Resume auto-orbit"}
          >
            {autoOrbit ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => setPreset("iso")}
            className="rounded p-1 text-slate-300 transition hover:bg-white/10 hover:text-white"
            aria-label="Reset camera"
            title="Reset camera"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* 3D Canvas Stage */}
      <div ref={containerRef} className="relative min-h-0 flex-1 select-none">
        <canvas
          ref={canvasRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={() => {
            dragRef.current.active = false;
            setHovered(null);
          }}
          className={`block h-full w-full touch-none ${
            hovered ? "cursor-pointer" : "cursor-grab active:cursor-grabbing"
          }`}
        />

        {/* Hover Telemetry Tooltip */}
        {hovered && (
          <div
            className="pointer-events-none absolute z-20 w-64 rounded-lg border border-white/15 bg-[#0f141e]/95 p-3 shadow-xl backdrop-blur-md"
            style={{
              left: Math.min(Math.max(12, hovered.x + 14), (containerRef.current?.clientWidth || 500) - 270),
              top: Math.max(12, hovered.y - 24),
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-mono text-[11px] font-semibold text-white">
                {hovered.node.name}
              </span>
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ background: SEVERITY_COLORS[hovered.node.severity].top }}
              />
            </div>
            <p className="mt-0.5 font-mono text-[10px] text-slate-400">
              ns/{hovered.node.namespace}
              {hovered.node.pod.reason ? ` · ${hovered.node.pod.reason}` : ""}
            </p>
            <div className="mt-2 flex items-center justify-between border-t border-white/10 pt-2 font-mono text-[10px] text-slate-300">
              <span>Restarts: {hovered.node.pod.restart_count}</span>
              {hovered.node.anomaly && (
                <span>Score: {hovered.node.anomaly.score.toFixed(2)}</span>
              )}
            </div>
            {hovered.node.anomaly?.contributing_features?.[0] && (
              <p className="mt-1 truncate font-mono text-[10px] text-amber-300/90">
                {hovered.node.anomaly.contributing_features[0].name} (z=
                {hovered.node.anomaly.contributing_features[0].zscore.toFixed(1)})
              </p>
            )}
            <p className="mt-1.5 flex items-center gap-1 text-[10px] text-emerald-300">
              <Maximize2 className="h-2.5 w-2.5" /> Click monolith to diagnose
            </p>
          </div>
        )}
      </div>

      {/* Bottom Legend Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/8 bg-[#121722]/90 px-4 py-2 font-mono text-[10px] text-slate-400">
        <div className="flex flex-wrap items-center gap-3">
          {(["critical", "image", "warning", "anomaly", "healthy"] as const).map((sev) => (
            <span key={sev} className="flex items-center gap-1.5">
              <span
                className="h-2 w-2 rounded-xs"
                style={{ background: SEVERITY_COLORS[sev].top }}
              />
              {SEVERITY_COLORS[sev].label}
            </span>
          ))}
        </div>
        <span className="text-slate-500">
          {disruptions.length > 0 ? `${disruptions.length} active disruption arcs` : "Topology live"}
        </span>
      </div>
    </div>
  );
}
