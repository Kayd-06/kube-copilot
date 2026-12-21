"use client";

import type { AnomalyScore } from "@/lib/types";

export function SparklineChart({
  series,
  flagged = false,
  width = 128,
  height = 34,
}: {
  series: AnomalyScore["series"];
  flagged?: boolean;
  width?: number;
  height?: number;
}) {
  const values = series.map((sample) => sample.memory_mib);
  if (values.length < 2) {
    return (
      <span className="inline-block w-28 font-mono text-[11.5px] text-[#767d8d]">
        no series yet
      </span>
    );
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const padY = 4;

  const points = values.map((value, index) => {
    const x = (index / (values.length - 1)) * width;
    const y = height - ((value - min) / span) * (height - padY * 2) - padY;
    return { x, y };
  });

  const linePath = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const areaPath = `${linePath} L${width},${height} L0,${height} Z`;
  const last = points[points.length - 1];
  const stroke = flagged ? "#e11d48" : "#059669";
  const fill = flagged ? "rgba(225, 29, 72, 0.12)" : "rgba(5, 150, 105, 0.12)";

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="shrink-0 overflow-visible"
      aria-label={`Memory trend from ${min.toFixed(0)} to ${max.toFixed(0)} MiB`}
    >
      <path d={areaPath} fill={fill} />
      <path
        d={linePath}
        fill="none"
        stroke={stroke}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={last.x} cy={last.y} r="2.4" fill={stroke} />
    </svg>
  );
}
