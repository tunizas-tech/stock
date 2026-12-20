"use client";
// 홈 맨 위 "지수 추세" 현황판(설계 docs/superpowers/specs/2026-12-20-index-trend-design.md).
// 매매 신호가 아니다 — 지금 어디쯤인지 보여주는 표일 뿐이라 문구도 예측처럼 쓰지 않는다.
import { useEffect, useState } from "react";
import type { TrendRow } from "@/lib/server/trend-data";
import { TREND_PERIODS } from "@/lib/trend/trend";
import { cellLabel, cellTone, TREND_LEGEND } from "@/lib/trend/format";

const PERIOD_HEAD: Record<(typeof TREND_PERIODS)[number], string> = { 20: "단기(20일)", 60: "중기(60일)", 200: "장기(200일)" };
// 국내 관례: 상승 빨강, 하락 파랑(앱의 gain/loss 토큰은 서양식이라 여기서는 쓰지 않는다)
const TONE_CLASS = { up: "text-red-600", down: "text-blue-600", flat: "text-muted", none: "text-muted" } as const;

type Load = { status: "loading" } | { status: "error" } | { status: "ok"; asOf: string; rows: TrendRow[] };

export function TrendTable({ onSelectIndex, selectedCode }: { onSelectIndex: (indexCode: string) => void; selectedCode?: string }) {
  const [load, setLoad] = useState<Load>({ status: "loading" });

  useEffect(() => {
    fetch("/api/trend")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: { asOf: string; rows: TrendRow[] }) => setLoad({ status: "ok", asOf: j.asOf, rows: j.rows }))
      .catch(() => setLoad({ status: "error" }));
  }, []);

  return (
    <section className="mb-8">
      <div className="mb-3 flex flex-wrap items-baseline gap-x-3">
        <h2 className="font-serif text-xl font-semibold text-ink">지수 추세</h2>
        <span className="text-xs text-muted">현황판 · 매매 신호 아님</span>
      </div>
      <div className="overflow-x-auto rounded-xl2 border border-line bg-surface">
        {load.status === "loading" && <p className="p-4 text-sm text-muted">불러오는 중…</p>}
        {load.status === "error" && <p className="p-4 text-sm text-muted">지수 추세를 불러오지 못했습니다</p>}
        {load.status === "ok" && (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs text-muted">
                <th className="px-4 py-2 font-normal">지수</th>
                {TREND_PERIODS.map((p) => (
                  <th key={p} className="px-4 py-2 text-right font-normal">{PERIOD_HEAD[p]}</th>
                ))}
                <th className="px-4 py-2 text-right font-normal">기준일</th>
              </tr>
            </thead>
            <tbody>
              {load.rows.map((r) => {
                const code = r.indexCode;
                const selected = code !== undefined && code === selectedCode;
                return (
                  <tr
                    key={r.key}
                    onClick={code ? () => onSelectIndex(code) : undefined}
                    onKeyDown={code ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelectIndex(code); } } : undefined}
                    tabIndex={code ? 0 : undefined}
                    role={code ? "button" : undefined}
                    aria-label={code ? `${r.label} 차트 보기` : undefined}
                    className={`border-b border-line/60 last:border-0 ${code ? "cursor-pointer hover:bg-accent/5" : ""} ${selected ? "bg-accent/10" : ""}`}
                  >
                    <td className="px-4 py-2 text-ink">{r.label}</td>
                    {r.error ? (
                      <td colSpan={TREND_PERIODS.length + 1} className="px-4 py-2 text-right text-xs text-muted">{r.error}</td>
                    ) : (
                      <>
                        {TREND_PERIODS.map((p) => (
                          <td key={p} className={`tabular px-4 py-2 text-right ${TONE_CLASS[cellTone(r.cells[p])]}`}>
                            {cellLabel(r.cells[p])}
                          </td>
                        ))}
                        <td className="tabular px-4 py-2 text-right text-xs text-muted">
                          {r.lastDate ?? "—"}
                          {r.stale && <span className="ml-1 text-loss">데이터 오래됨</span>}
                        </td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      <p className="mt-2 text-xs text-muted">{TREND_LEGEND}</p>
    </section>
  );
}
