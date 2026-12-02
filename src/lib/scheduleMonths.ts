import { CelebrityProfile, ScheduleItem } from '@/types';

export const DEFAULT_VISIBLE_SCHEDULE_MONTHS = [11, 12];
export const ALL_SCHEDULE_MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

/**
 * Sắp tháng theo chu kỳ lịch diễn (cuối năm trước, đầu năm sau): 7→12 rồi 1→6.
 * @param {number[]} months Danh sách tháng.
 * @returns {number[]}
 */
export function sortScheduleMonths(months: number[]): number[] {
  const unique = [...new Set(months.filter((month) => Number.isInteger(month) && month >= 1 && month <= 12))];
  return unique.sort((left, right) => scheduleMonthRank(left) - scheduleMonthRank(right));
}

/**
 * Thứ tự ưu tiên để so sánh tháng qua năm.
 * @param {number} month Tháng 1–12.
 * @returns {number}
 */
function scheduleMonthRank(month: number): number {
  return month >= 7 ? month : month + 12;
}

/**
 * Các tháng được hiện trên trang lịch public.
 * @param {CelebrityProfile | undefined} profile Profile đã lưu.
 * @returns {number[]} Tháng theo thứ tự lịch diễn.
 */
export function resolveVisibleScheduleMonths(profile?: CelebrityProfile): number[] {
  const raw = profile?.visibleScheduleMonths;
  if (!Array.isArray(raw) || raw.length === 0) {
    return sortScheduleMonths(DEFAULT_VISIBLE_SCHEDULE_MONTHS);
  }
  const months = sortScheduleMonths(raw.map((value) => Number(value)));
  return months.length > 0 ? months : sortScheduleMonths(DEFAULT_VISIBLE_SCHEDULE_MONTHS);
}

/**
 * Tập tháng dùng cho admin: tháng đang có sự kiện + tháng đang bật hiện.
 * @param {ScheduleItem[]} schedules Danh sách sự kiện.
 * @param {number[]} visibleMonths Tháng đang hiện public.
 * @returns {number[]}
 */
export function resolveManagedScheduleMonths(
  schedules: ScheduleItem[],
  visibleMonths: number[]
): number[] {
  const fromData = schedules.map((item) => item.month);
  return sortScheduleMonths([...fromData, ...visibleMonths, ...DEFAULT_VISIBLE_SCHEDULE_MONTHS]);
}

/**
 * Nhãn nút lọc tháng.
 * @param {number} month Số tháng.
 * @returns {string}
 */
export function scheduleMonthLabel(month: number): string {
  return `Tháng ${month}`;
}

/**
 * Chuỗi tháng gọn cho post-it (vd: "11 & 12", "12 · 1 · 3").
 * @param {number[]} months Tháng đã sắp.
 * @returns {string}
 */
export function formatScheduleMonthsShort(months: number[]): string {
  const sorted = sortScheduleMonths(months);
  if (sorted.length === 0) return '';
  if (sorted.length === 1) return String(sorted[0]);
  if (sorted.length === 2) return `${sorted[0]} & ${sorted[1]}`;
  return sorted.join(' · ');
}

/**
 * Nhãn post-it góc bảng lịch theo tháng đang hiện + năm từ dữ liệu.
 * @param {number[]} visibleMonths Tháng public.
 * @param {ScheduleItem[]} schedules Sự kiện (để lấy năm).
 * @returns {string}
 */
export function formatSchedulePostitLabel(
  visibleMonths: number[],
  schedules: ScheduleItem[] = []
): string {
  const months = sortScheduleMonths(visibleMonths);
  const monthPart = formatScheduleMonthsShort(months) || '—';
  const years = [
    ...new Set(
      schedules
        .filter((item) => months.includes(item.month) && Number.isFinite(item.year))
        .map((item) => Number(item.year))
        .sort((left, right) => left - right)
    ),
  ];
  const yearPart =
    years.length === 0
      ? String(new Date().getFullYear())
      : years.length === 1
        ? String(years[0])
        : `${years[0]}–${years[years.length - 1]}`;
  return `THÁNG ${monthPart} ★ ${yearPart} ✔`;
}

/**
 * Class màu sticker / tab theo tháng.
 * @param {number} month Số tháng.
 * @param {'tab' | 'sticker'} kind Kiểu UI.
 * @returns {string}
 */
export function scheduleMonthToneClass(month: number, kind: 'tab' | 'sticker' = 'tab'): string {
  // Class strings must stay complete so Tailwind JIT can pick them up (also scanned via src/lib).
  if (month === 11) {
    return kind === 'sticker'
      ? 'bg-brand-yellow text-black'
      : 'bg-brand-yellow text-black font-black';
  }
  if (month === 12) {
    return kind === 'sticker'
      ? 'bg-brand-green text-white'
      : 'bg-brand-green text-white font-black';
  }
  if (month <= 3) {
    return kind === 'sticker'
      ? 'bg-brand-blue text-white'
      : 'bg-brand-blue text-white font-black';
  }
  if (month <= 6) {
    return kind === 'sticker'
      ? 'bg-brand-purple text-black'
      : 'bg-brand-purple text-black font-black';
  }
  return kind === 'sticker'
    ? 'bg-brand-amber text-black'
    : 'bg-brand-amber text-black font-black';
}
