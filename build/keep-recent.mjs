const shift = (date, n) => new Date(Date.parse(date) + n * 86_400_000).toISOString().slice(0, 10)

/**
 * The feed published each evening starts from the next day. Carries over the two days before it from the
 * previous file, so that tonight's trains, and those running past midnight, don't disappear.
 */
export function keepRecent(previous, trips) {
  const first = trips.map(t => t[1][1]).sort()[0]
  const [from, to] = [shift(first, -2), shift(first, -1)]
  return (previous?.trips ?? [])
    .filter(([, [, start, end]]) => start <= to && end >= from)
    .map(([train, [mask, start, end], stops]) => [train, [mask, start > from ? start : from, end < to ? end : to], stops])
}
