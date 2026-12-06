// 주의: krx-calendar.json의 2027 평일 휴장일은 2026-12-07에 KIS chk-holiday(실전 키)로 대조했다.
// (JSON은 주석을 못 담아 여기에 적는다.) 개장일·수능일처럼 개장 시각이 다른 특별일(special)은
// 그 API가 알려주지 않으므로 대조하지 못했다 — 특히 2027-11-18(수능)은 날짜 확인 필요.
//
// KRX 장 시간·휴장 달력 — 순수 함수. 서버 TZ(컨테이너는 UTC)에 의존하지 않도록
// src/lib/kst.ts처럼 고정 +9h 오프셋 상수로만 계산한다.
import rawCalendar from "./krx-calendar.json";

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const SLOT_MS = 5 * 60 * 1000;
const MIN = 60 * 1000;

const DEFAULT_OPEN = "09:00";
const DEFAULT_CLOSE = "15:30";

export interface KrxCalendar {
  years: Record<
    string,
    { holidays: string[]; special?: Record<string, { open: string; close: string }> }
  >;
}

export interface SessionDay {
  date: string;
  open: boolean;
  openAt: string; // "HH:MM" KST
  closeAt: string; // "HH:MM" KST
}

const defaultCalendar = rawCalendar as KrxCalendar;

function toMinutes(hm: string): number {
  const [h, m] = hm.split(":").map(Number);
  return h * 60 + m;
}

/** 해당 날짜의 장 정보. 주말·휴장일은 open:false. */
export function sessionFor(date: string, cal: KrxCalendar = defaultCalendar): SessionDay {
  // 날짜 문자열을 UTC 자정으로 파싱해 요일만 본다(TZ 무관).
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  const year = cal.years[date.slice(0, 4)];
  const closedDay = dow === 0 || dow === 6 || !!year?.holidays.includes(date);
  const special = year?.special?.[date];
  return {
    date,
    open: !closedDay,
    openAt: special?.open ?? DEFAULT_OPEN,
    closeAt: special?.close ?? DEFAULT_CLOSE,
  };
}

/** 5분 내림한 슬롯 시작. KST 기준 내림이지만 5분 단위라 UTC와 같다. ISO(UTC) 문자열. */
export function slotOf(now: Date): string {
  const t = now.getTime() + KST_OFFSET_MS;
  return new Date(Math.floor(t / SLOT_MS) * SLOT_MS - KST_OFFSET_MS).toISOString();
}

function kstMinuteOfDay(slotIso: string): number {
  const t = Date.parse(slotIso) + KST_OFFSET_MS;
  return Math.floor((((t % 86_400_000) + 86_400_000) % 86_400_000) / MIN);
}

/**
 * 슬롯의 단계. 계산 구간 = 개장+5분 ~ 마감−10분, 마감 기록 = 마감+5분 한 슬롯.
 * 휴장일은 전부 "after".
 */
export function phaseOf(
  slotIso: string,
  day: SessionDay,
): "before" | "compute" | "close_record" | "after" {
  if (!day.open) return "after";
  const m = kstMinuteOfDay(slotIso);
  const open = toMinutes(day.openAt);
  const close = toMinutes(day.closeAt);
  if (m < open + 5) return "before";
  if (m <= close - 10) return "compute";
  if (m === close + 5) return "close_record";
  return "after";
}

/** 정상 계산 회차 슬롯 전부(개장+5분 ~ 마감−10분, 5분 간격). 휴장일은 빈 배열. */
export function expectedComputeSlots(day: SessionDay): string[] {
  if (!day.open) return [];
  const dayStartUtc = Date.parse(`${day.date}T00:00:00Z`) - KST_OFFSET_MS;
  const out: string[] = [];
  for (let m = toMinutes(day.openAt) + 5; m <= toMinutes(day.closeAt) - 10; m += 5) {
    out.push(new Date(dayStartUtc + m * MIN).toISOString());
  }
  return out;
}

/** 달력에 그 해 데이터가 있는가. 없으면 health·요약에서 경고한다. */
export function calendarHasYear(year: number, cal: KrxCalendar = defaultCalendar): boolean {
  return String(year) in cal.years;
}
