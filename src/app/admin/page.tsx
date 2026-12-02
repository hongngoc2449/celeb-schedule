import { checkAdminAuth } from '@/lib/auth';
import { redirect } from 'next/navigation';
import { getSchedules, getProfile } from '@/lib/db';
import ScheduleManagerClient from '@/components/admin/ScheduleManagerClient';
import { resolveVisibleScheduleMonths } from '@/lib/scheduleMonths';

export const dynamic = 'force-dynamic';

export default async function AdminSchedulesPage() {
  const isAuth = await checkAdminAuth();
  if (!isAuth) {
    redirect('/admin/login');
  }

  const [schedules, profile] = await Promise.all([getSchedules(), getProfile()]);

  return (
    <ScheduleManagerClient
      initialSchedules={schedules}
      initialVisibleMonths={resolveVisibleScheduleMonths(profile)}
    />
  );
}

