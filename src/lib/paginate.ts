/**
 * Fetch every row from a Supabase query, paging past PostgREST's 1000-row cap.
 * Pass a builder that applies `.range(from, to)` to your query.
 *
 * ORDER YOUR QUERY, and order it by something unique. Range paging is offset
 * paging: `range(1000, 1999)` means "rows 1001-2000 of whatever order the
 * planner felt like", so without a stable ORDER BY the same row can come back
 * on two pages while another never appears at all. A non-unique sort key
 * (scheduled_time, day_of_week, name) is not enough on its own -- tie-break on
 * the primary key.
 *
 * Pages are fetched in overlapping waves rather than one at a time, because
 * the sequential loop was the measured cost on /routes/dashboard: 1420 rows is
 * two pages, and two pages of a joined SELECT cost two full serial round trips
 * for no reason. The first wave is speculative -- we ask for page 1 before
 * page 0 has told us whether it exists -- which trades one cheap empty request
 * on small result sets for halving the wall clock on the large ones. Waves
 * then double up to `concurrency` so a genuinely big table (the 6.5k visits
 * table) does not walk there one page per round trip.
 *
 * Stopping is deliberately identical to the old sequential loop: the first
 * short page ends the fetch and anything from later pages in the same wave is
 * discarded. Normally those pages are empty anyway; if a concurrent insert
 * made one of them non-empty, keeping it would splice in rows across a gap we
 * never read. Matching the sequential result exactly is worth more than one
 * extra row.
 *
 * DO NOT come back here to make a slow page faster. The waves were measured
 * and they are not the cost; the SHAPE of the query passed in is. Against the
 * 1503-client tenant:
 *
 *   customers, 1000 rows, no embed .............  505ms
 *   customers, 1000 rows, + locations(...) ..... 1419ms
 *   customers,   60 rows, + locations(...) .....  731ms   <-- sixty rows
 *   locations, 1000 bare ids ...................  569ms
 *
 * The embed costs roughly the same whether it carries sixty rows or a
 * thousand, which is why shrinking the page -- server-side pagination, an
 * infinite-scroll cursor -- buys almost nothing on a joined select, and why
 * more parallelism buys nothing either: two pages already go out together.
 * What works is asking for less per request. Fetch the list narrow, fetch the
 * joined half beside it, and stitch the two in the browser; each half then
 * pages in one wave and the screen paints on the first half. Customers.tsx and
 * RouteDashboard.tsx's unscheduled bin are both written that way.
 *
 * Callers: Customers, Expenses, InvoiceCreate, JobCreate, Jobs, Leads,
 * Payments, ImportData, AddCustomer, Schedule, RouteDashboard,
 * AdminImportExport, MonthlyForecastTab, RouteHealthTab, route-changes,
 * route-schedule, service-days. A change to the contract here reaches all of
 * them.
 */
export async function paginateAll<T = any>(
  makeQuery: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>,
  pageSize = 1000,
  maxRows = 50000,
  concurrency = 4,
): Promise<T[]> {
  const maxPages = Math.max(1, Math.ceil(maxRows / pageSize));

  const fetchPage = async (page: number): Promise<T[]> => {
    const from = page * pageSize;
    const { data, error } = await makeQuery(from, from + pageSize - 1);
    if (error) throw error;
    return data || [];
  };

  const out: T[] = [];
  let nextPage = 0;
  let waveSize = Math.min(2, concurrency);

  while (nextPage < maxPages) {
    const size = Math.min(waveSize, concurrency, maxPages - nextPage);
    const wave = await Promise.all(
      Array.from({ length: size }, (_, i) => fetchPage(nextPage + i)),
    );

    let reachedEnd = false;
    for (const rows of wave) {
      out.push(...rows);
      if (rows.length < pageSize) { reachedEnd = true; break; }
    }
    if (reachedEnd) break;

    nextPage += size;
    waveSize = Math.min(waveSize * 2, concurrency);
  }

  return out;
}
