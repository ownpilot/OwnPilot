/** How the profiles show a schedule. */

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function cronToHuman(cron: string): string {
  if (!cron) return 'Not scheduled';
  const parts = cron.trim().split(/\s+/);
  if (parts.length < 5) return cron;

  // Length already checked above — safe to assert
  const minute = parts[0]!;
  const hour = parts[1]!;
  const dow = parts[4]!;

  // */N * * * * → Every N minutes
  if (minute.startsWith('*/') && hour === '*') {
    return `Every ${minute.slice(2)} minutes`;
  }

  // 0 */N * * * → Every N hours
  if (minute === '0' && hour.startsWith('*/')) {
    const n = parseInt(hour.slice(2), 10);
    return n === 1 ? 'Every hour' : `Every ${n} hours`;
  }

  // Specific times with day-of-week
  if (dow !== '*' && hour !== '*' && minute !== '*') {
    const timeStr = formatCronTime(minute, hour);
    const days = dow
      .split(',')
      .map((d) => DAY_NAMES[parseInt(d, 10)] ?? d)
      .join(', ');
    return `${days} at ${timeStr}`;
  }

  // Multiple times per day: 0 9,13,18 * * *
  if (hour.includes(',') && minute !== '*') {
    const times = hour.split(',').map((h) => formatCronTime(minute, h));
    return `Daily at ${times.join(', ')}`;
  }

  // Daily at specific time: 0 9 * * *
  if (hour !== '*' && minute !== '*' && dow === '*') {
    return `Daily at ${formatCronTime(minute, hour)}`;
  }

  return cron;
}

function formatCronTime(minute: string, hour: string): string {
  const h = parseInt(hour, 10);
  const m = parseInt(minute, 10);
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
  return m === 0 ? `${h12} ${period}` : `${h12}:${String(m).padStart(2, '0')} ${period}`;
}
