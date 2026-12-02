import { CelebrityProfile } from '@/types';

export const DEFAULT_VISIBLE_SCHEDULE_MONTHS = [11, 12];

/**
 * Các tháng được hiện trên trang lịch public.
 * @param {CelebrityProfile | undefined} profile Profile đã lưu.
 * @returns {number[]} Tháng tăng dần, tối thiểu 1 tháng.
 */
export function resolveVisibleScheduleMonths(profile?: CelebrityProfile): number[] {
  const raw = profile?.visibleScheduleMonths;
  if (!Array.isArray(raw) || raw.length === 0) {
    return [...DEFAULT_VISIBLE_SCHEDULE_MONTHS];
  }
  const months = [...new Set(raw.map((value) => Number(value)))]
    .filter((month) => Number.isInteger(month) && month >= 1 && month <= 12)
    .sort((left, right) => left - right);
  return months.length > 0 ? months : [...DEFAULT_VISIBLE_SCHEDULE_MONTHS];
}

/**
 * Nhãn nút lọc tháng.
 * @param {number} month Số tháng.
 * @returns {string}
 */
export function scheduleMonthLabel(month: number): string {
  return `Tháng ${month}`;
}
