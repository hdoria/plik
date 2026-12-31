import type { ReactNode } from "react";

const back = [
  74, 69, 76, 66, 72, 60, 74, 76, 68, 72, 59, 67, 78, 71, 65, 72, 60,
];
const front = [84, 91, 95, 81, 89, 83, 92, 90, 82, 87, 80, 90, 84];

function Keycap({
  x,
  y,
  size,
  color,
  label,
}: {
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly color: string;
  readonly label?: string;
}): ReactNode {
  return (
    <g transform={`translate(${x} ${y}) scale(${size / 40})`}>
      <rect width="40" height="98" rx="8" fill={color} />
      <rect
        x="4"
        y="2"
        width="32"
        height="32"
        rx="6"
        fill="white"
        opacity={label === undefined ? 0.16 : 0.28}
      />
      <path
        d="M12 4H28"
        stroke="white"
        strokeWidth="1.5"
        strokeLinecap="round"
        opacity=".44"
      />
      {label !== undefined && (
        <text
          x="20"
          y="23"
          textAnchor="middle"
          fill="var(--art-ink)"
          fontSize={label.length > 2 ? 13 : 17}
          fontWeight="800"
        >
          {label}
        </text>
      )}
    </g>
  );
}

// The workspace name sits over the clear sky. The wider keys keep the edges filled
// as the sidebar grows. The same drawing appears in the appearance picker.
export function KeyboardHorizon({ id }: { readonly id: string }): ReactNode {
  return (
    <svg
      className="landscape landscape--brand"
      viewBox="0 0 320 136"
      preserveAspectRatio="xMidYMax meet"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`keys-${id}`} x2="0" y2="1">
          <stop offset=".16" stopColor="var(--art-sky)" />
          <stop offset="1" stopColor="var(--art-glow)" />
        </linearGradient>
      </defs>
      <rect x="-320" width="960" height="136" fill={`url(#keys-${id})`} />
      {back.map((y, i) => {
        const x = i * 24 - 38;
        return <Keycap key={x} x={x} y={y} size={21} color="var(--art-key)" />;
      })}
      <g transform="translate(180 44)">
        <rect width="52" height="86" rx="11" fill="#9892c7" />
        <rect x="4" y="3" width="44" height="44" rx="8" fill="#f5f6fc" />
        <path
          d="M23 20V15a5 5 0 1 0-5 5h16a5 5 0 1 0-5-5v18a5 5 0 1 0 5-5H18a5 5 0 1 0 5 5Z"
          fill="none"
          stroke="var(--art-ink)"
          strokeWidth="3.2"
          strokeLinejoin="round"
        />
      </g>
      {front.map((y, i) => {
        const x = i * 32 - 45;
        return (
          <Keycap key={x} x={x} y={y} size={29} color="var(--art-front)" />
        );
      })}
      <Keycap x={-6} y={84} size={49} color="#ff5fb7" label="esc" />
      <Keycap x={48} y={99} size={38} color="var(--notice)" label="F5" />
      <Keycap x={230} y={100} size={37} color="var(--art-mint)" label="#" />
      <Keycap x={272} y={86} size={46} color="#3fb9f0" label="@" />
      <rect x="-320" y="130" width="960" height="6" fill="var(--bar)" />
    </svg>
  );
}
