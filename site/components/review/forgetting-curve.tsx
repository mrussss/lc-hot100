// 一张示意性的遗忘曲线：每到一个复习节点，记忆保持率回升，
// 下一次遗忘更慢。它表达的是复习节奏，不是实测的个体记忆数据。
const DAYS = [1, 3, 7, 15, 30] as const;
const WIDTH = 420;
const HEIGHT = 190;
const LEFT = 26;
const RIGHT = 18;
const TOP = 30;
const BASELINE = 150;
const BOTTOMS = [112, 104, 94, 84, 73];
const xs = [LEFT, ...DAYS.map((day) => LEFT + (Math.sqrt(day) / Math.sqrt(30)) * (WIDTH - LEFT - RIGHT))];

function buildCurve() {
  let d = `M ${xs[0]} ${TOP}`;
  for (let i = 0; i < DAYS.length; i++) {
    const x0 = xs[i];
    const x1 = xs[i + 1];
    const dx = x1 - x0;
    const y1 = BOTTOMS[i];
    const dy = y1 - TOP;
    d += ` C ${x0 + dx * 0.24} ${TOP + dy * 0.30}, ${x0 + dx * 0.62} ${TOP + dy * 0.78}, ${x1} ${y1}`;
    if (i < DAYS.length - 1) d += ` L ${x1} ${TOP}`;
  }
  return d;
}

const CURVE = buildCurve();
const AREA = `${CURVE} L ${xs[xs.length - 1]} ${BASELINE} L ${xs[0]} ${BASELINE} Z`;

export function ForgettingCurve() {
  return (
    <svg
      aria-label="艾宾浩斯复习节奏示意：学习后在 1、3、7、15、30 天复习，遗忘曲线回升，之后的遗忘更慢"
      className="h-auto w-full overflow-visible"
      role="img"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
    >
      <title>艾宾浩斯复习节奏示意</title>
      <desc>复习间隔为 1、3、7、15、30 天。每次复习后记忆保持率回升，下一次遗忘曲线更平缓。这是节奏示意，不是个人实测数据。</desc>
      <defs>
        <linearGradient id="review-curve-fill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="var(--accent)" stopOpacity="0.18" />
          <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <g aria-hidden="true">
        {[TOP, 86, BASELINE].map((y) => (
          <line key={y} stroke="var(--border)" strokeDasharray="2 5" strokeWidth="1" x1={LEFT} x2={WIDTH - RIGHT} y1={y} y2={y} />
        ))}
        {xs.slice(1).map((x) => (
          <line key={x} stroke="var(--border)" strokeDasharray="2 5" strokeWidth="1" x1={x} x2={x} y1={TOP} y2={BASELINE} />
        ))}
        <text fill="var(--muted)" fontFamily="var(--font-mono)" fontSize="9" x={LEFT} y={TOP - 9}>记住</text>
        <text fill="var(--muted)" fontFamily="var(--font-mono)" fontSize="9" x={LEFT} y={BASELINE + 12}>遗忘</text>
        <path d={AREA} fill="url(#review-curve-fill)" />
        <path d={CURVE} fill="none" stroke="var(--accent)" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" />
        {xs.slice(1).map((x, index) => (
          <g key={DAYS[index]}>
            <circle cx={x} cy={BOTTOMS[index]} fill="var(--background)" r="4.5" stroke="var(--accent)" strokeWidth="2" />
            <circle cx={x} cy={BOTTOMS[index]} fill="var(--accent)" r="1.6" />
          </g>
        ))}
        {DAYS.map((day, index) => (
          <text
            fill="var(--muted)"
            fontFamily="var(--font-mono)"
            fontSize="10"
            key={day}
            textAnchor={index === DAYS.length - 1 ? "end" : "middle"}
            x={xs[index + 1] + (index === DAYS.length - 1 ? 3 : 0)}
            y={176}
          >
            {day} 天
          </text>
        ))}
      </g>
    </svg>
  );
}
