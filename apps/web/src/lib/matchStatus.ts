/** PRD 5.5: bracket match nodes are color-coded by status (pending/reported/disputed/resolved). */
export function matchStatusClassName(status: string): string {
  switch (status) {
    case "reported":
      return "border-verdikt-amber-500 text-verdikt-amber-500";
    case "disputed":
      return "border-verdikt-red-500 text-verdikt-red-400";
    case "resolved":
    case "confirmed":
      return "border-verdikt-green-500 text-verdikt-green-500";
    default:
      return "border-verdikt-navy-700 text-verdikt-ink-200";
  }
}
