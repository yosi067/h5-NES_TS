/** 農曆的月與日；瀏覽器沒有農曆就回傳 null。 */
export function lunar(date: Date): { month: number; day: number } | null {
  try {
    const format = new Intl.DateTimeFormat('en-u-ca-chinese', { month: 'numeric', day: 'numeric' });
    if (format.resolvedOptions().calendar !== 'chinese') return null;
    const parts = format.formatToParts(date), read = (type: string) => parseInt(parts.find((part) => part.type === type)?.value ?? '', 10);
    const month = read('month'), day = read('day');
    return month && day ? { month, day } : null;
  } catch { return null; }
}
