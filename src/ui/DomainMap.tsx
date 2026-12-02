import { useMemo, useRef } from 'react';
import { Frac } from '../core/fraction';
import { FamilyConfig, FamilyResult, LatticePoint, PolyVertex } from '../core/family';

/**
 * 参数平面工作区地图：闭区间矩形、半平面交集凸多边形（斜边域）、以及每个
 * 格点的可行/拒绝状态。坐标换算只用浮点定位，所有分类结论来自精确引擎。
 */

export interface DomainMapProps {
  config: FamilyConfig;
  result: FamilyResult;
  selected: LatticePoint | null;
  onSelect: (p: LatticePoint) => void;
}

const W = 340;
const H = 300;
const PAD = 34;

function num(v: Frac): number {
  return Number(v.n) / Number(v.d);
}

export default function DomainMap({ config, result, selected, onSelect }: DomainMapProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [pu, pv] = config.params;
  const uMin = num(pu.min);
  const uMax = num(pu.max);
  const vMin = num(pv.min);
  const vMax = num(pv.max);

  const toX = (u: number) => PAD + ((u - uMin) / Math.max(uMax - uMin, 1e-9)) * (W - 2 * PAD);
  const toY = (v: number) => H - PAD - ((v - vMin) / Math.max(vMax - vMin, 1e-9)) * (H - 2 * PAD);

  const acceptedSet = useMemo(
    () => new Set(result.accepted.map((p) => `${p.u.toCanonical()}|${p.v.toCanonical()}`)),
    [result],
  );

  const polygonPath = useMemo(() => {
    if (!result.polygon || result.polygon.length === 0) return '';
    return result.polygon
      .map((q: PolyVertex, i: number) => `${i === 0 ? 'M' : 'L'} ${toX(num(q.u)).toFixed(2)} ${toY(num(q.v)).toFixed(2)}`)
      .join(' ') + ' Z';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result.polygon, uMin, uMax, vMin, vMax]);

  // 只在格点密度可辨时画全部点；过密时抽样但 accepted 始终全画。
  const total = result.totalGrid;
  const dense = total > 900;
  const rejectedDots = dense ? result.rejected.filter((_, i) => i % Math.ceil(result.rejected.length / 400) === 0) : result.rejected;

  const tickU = niceTicks(uMin, uMax, 6);
  const tickV = niceTicks(vMin, vMax, 5);

  return (
    <div className="domain-map">
      <svg ref={svgRef} width={W} height={H} role="img" aria-label="参数平面可行域">
        {/* 区间矩形背景 */}
        <rect
          x={toX(uMin)}
          y={toY(vMax)}
          width={toX(uMax) - toX(uMin)}
          height={toY(vMin) - toY(vMax)}
          fill="#f8fafc"
          stroke="#cbd5e1"
          strokeWidth={1}
        />
        {/* 网格刻度 */}
        {tickU.map((t) => (
          <g key={`tu${t}`}>
            <line x1={toX(t)} y1={toY(vMin)} x2={toX(t)} y2={toY(vMax)} stroke="#eef2f7" />
            <text x={toX(t)} y={H - PAD + 14} fontSize={9} textAnchor="middle" fill="#64748b">{formatTick(t)}</text>
          </g>
        ))}
        {tickV.map((t) => (
          <g key={`tv${t}`}>
            <line x1={toX(uMin)} y1={toY(t)} x2={toX(uMax)} y2={toY(t)} stroke="#eef2f7" />
            <text x={PAD - 6} y={toY(t) + 3} fontSize={9} textAnchor="end" fill="#64748b">{formatTick(t)}</text>
          </g>
        ))}

        {/* 半平面交集凸多边形 */}
        {polygonPath && <path d={polygonPath} fill="#bbf7d0" fillOpacity={0.55} stroke="#047857" strokeWidth={1.6} />}
        {result.continuousEmpty && (
          <text x={W / 2} y={H / 2} fontSize={11} textAnchor="middle" fill="#b91c1c">连续可行域为空</text>
        )}

        {/* 被拒格点 */}
        {rejectedDots.map((p) => (
          <circle
            key={`r${p.u.toCanonical()}|${p.v.toCanonical()}`}
            cx={toX(num(p.u))}
            cy={toY(num(p.v))}
            r={dense ? 1.4 : 2.4}
            fill="#fecaca"
            stroke="#ef4444"
            strokeWidth={0.5}
            opacity={0.85}
          />
        ))}

        {/* 可行格点（始终全画，可点击预览） */}
        {result.accepted.map((p) => {
          const k = `${p.u.toCanonical()}|${p.v.toCanonical()}`;
          const isSel = selected !== null && selected.u.eq(p.u) && selected.v.eq(p.v);
          return (
            <g
              key={k}
              className="domain-cell"
              role="button"
              data-u={p.u.toCanonical()}
              data-v={p.v.toCanonical()}
              onClick={() => onSelect({ u: p.u, v: p.v })}
            >
              <title>{`(${p.u.toCanonical()}, ${p.v.toCanonical()}) 可行，点击预览`}</title>
              <circle
                cx={toX(num(p.u))}
                cy={toY(num(p.v))}
                r={isSel ? 6 : 4.5}
                fill={isSel ? '#1d4ed8' : '#047857'}
                stroke="#fff"
                strokeWidth={1.2}
              />
              {isSel && (
                <circle cx={toX(num(p.u))} cy={toY(num(p.v))} r={9.5} fill="none" stroke="#1d4ed8" strokeWidth={1.4} />
              )}
            </g>
          );
        })}

        {/* 轴标题 */}
        <text x={(toX(uMin) + toX(uMax)) / 2} y={H - 4} fontSize={11} textAnchor="middle" fill="#334155" fontWeight={700}>
          {pu.name}
        </text>
        <text x={12} y={(toY(vMin) + toY(vMax)) / 2} fontSize={11} textAnchor="middle" fill="#334155" fontWeight={700} transform={`rotate(-90 12 ${(toY(vMin) + toY(vMax)) / 2})`}>
          {pv.name}
        </text>
      </svg>

      <div className="domain-legend tiny muted">
        <span><i className="swatch" style={{ background: '#bbf7d0' }} />连续可行域（半平面交集）</span>
        <span><i className="swatch" style={{ background: '#047857', borderRadius: '50%' }} />可行格点（点击预览）</span>
        <span><i className="swatch" style={{ background: '#fecaca', borderRadius: '50%' }} />被拒格点</span>
      </div>
      <div className="tiny muted" style={{ marginTop: 4 }}>
        已画可行格点 {acceptedSet.size} 个；被拒 {result.rejected.length} 个（{dense ? '密点抽样显示' : '全部显示'}）。
      </div>
    </div>
  );
}

function niceTicks(min: number, max: number, count: number): number[] {
  const span = max - min;
  if (span <= 0) return [min];
  const raw = span / count;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const candidates = [1, 2, 2.5, 5, 10].map((m) => m * pow);
  const step = candidates.find((c) => c >= raw) ?? candidates[candidates.length - 1];
  const out: number[] = [];
  for (let t = Math.ceil(min / step) * step; t <= max + 1e-9; t += step) out.push(Number(t.toFixed(8)));
  return out;
}

function formatTick(t: number): string {
  return Number.isInteger(t) ? String(t) : t.toFixed(2);
}
