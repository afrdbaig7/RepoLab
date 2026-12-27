import { memo } from 'react';

// Each row hides the slope behind it. The highlighted path uses the very
// same projection as the wireframe, including where it crosses the ridges.
const rows = 48,
  columns = 70;
function point(x: number, z: number) {
  const hill = (cx: number, cz: number, w: number, d: number) =>
    Math.exp(-(((x - cx) / w) ** 2 + ((z - cz) / d) ** 2));
  const h =
    178 * hill(43, 18, 9, 13) +
    95 * hill(18, 26, 10, 10) +
    73 * hill(61, 25, 9, 8) +
    43 * hill(35, 32, 16, 7) +
    35 * hill(24, 8, 9, 8) +
    8 * Math.sin(x / 7 + z / 4) * Math.sin(z / 6);
  return [x * 7.75 + 8 + (24 - z) * 2.8, 153 + z * 4.4 - 0.6 * x - h].map((n) => Math.round(n * 10) / 10);
}
const indices = Array.from({ length: columns + 1 }, (_, i) => i);
function line(z: number) {
  return indices.map((x) => point(x, z).join(',')).join(' ');
}
const markers = [
  [17, 26],
  [43, 18],
  [60, 26],
];
export const Terrain = memo(function Terrain() {
  return (
    <svg aria-hidden="true" className="terrain" viewBox="-20 -28 634 426" fill="none">
      <defs>
        <radialGradient id="terrainFade" cx=".51" cy=".5" r=".52">
          <stop offset=".62" stopColor="white" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </radialGradient>
        <mask id="terrainArea">
          <rect x="-20" y="-28" width="634" height="426" fill="url(#terrainFade)" />
        </mask>
        <pattern id="survey" width="45" height="45" patternUnits="userSpaceOnUse">
          <path d="M0 45V0H45" stroke="currentColor" opacity=".17" strokeWidth=".7" />
          <path d="M0 3V0H3M42 0H45V3M45 42V45H42M3 45H0V42" stroke="currentColor" opacity=".4" />
        </pattern>
      </defs>
      <g mask="url(#terrainArea)">
        <rect x="-20" y="-28" width="634" height="426" fill="url(#survey)" />
        {Array.from({ length: rows }, (_, z) => (
          <g key={z} strokeLinejoin="round">
            <polygon
              points={
                line(z) +
                ' ' +
                indices
                  .slice()
                  .reverse()
                  .map((x) => point(x, z + 1).join(','))
                  .join(' ')
              }
              fill="var(--paper)"
              stroke="var(--paper)"
              strokeWidth="1.1"
            />
            <path
              d={'M' + line(z)}
              stroke="currentColor"
              strokeWidth={z % 6 === 0 ? 1.08 : 0.75}
              opacity=".76"
            />
            <path
              d={indices.map((x) => 'M' + point(x, z) + 'L' + point(x, z + 1)).join('')}
              stroke="currentColor"
              strokeWidth=".63"
              opacity=".52"
            />
          </g>
        ))}
      </g>
      <g stroke="var(--signal)">
        <path
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          d={
            'M' +
            Array.from({ length: 56 }, (_, i) => {
              const x = i + 9,
                z =
                  x <= 17
                    ? 34 - (x - 9)
                    : x <= 43
                      ? 26 - ((x - 17) * 8) / 26 + 3 * Math.sin(((x - 17) / 26) * Math.PI * 2)
                      : 18 + ((x - 43) * 8) / 17 + 4 * Math.sin(((x - 43) / 17) * Math.PI);
              return point(x, z).join(',');
            }).join(' ')
          }
        />
        {markers.map(([x, z]) => {
          const [cx, cy] = point(x, z);
          return (
            <g key={x} transform={'translate(' + cx + ' ' + cy + ')'}>
              <path d="M0 -10V-34" strokeDasharray="2 3" strokeWidth="1.2" />
              <path d="M-4 -36H4M0 -40V-32" strokeWidth="1.3" />
              <circle r="10" strokeWidth="1" fill="var(--paper)" fillOpacity=".8" />
              <circle r="5" fill="var(--signal)" />
            </g>
          );
        })}
      </g>
    </svg>
  );
});
