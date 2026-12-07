"""Keep a worker from allocating with credentials that expired during sleep.

iOS suspends the whole process. A worker that was about to allocate when the
device slept wakes with a credential snapshot that is no longer valid. The
shared client refreshes only after the session reports the expiry, which
costs a failed allocation round on every wake. Before a worker opens an
allocation it now asks the group whether the current credentials are still
valid, and refreshes them first if they are not. Established channels are not
affected.

Freshness is read from the shared credential cache, not from the group's own
copy: another group may have refreshed the cache while this one still holds
the expired set. The cache comparison is rounded to wall time, because a
time.Time read keeps its monotonic component, which stops advancing while
the device sleeps.
"""
from pathlib import Path
import sys

RAW_EXPIRY = "cache.creds.ExpiresAt)"
WALL_EXPIRY = "cache.creds.ExpiresAt.Round(0))"
EXPIRY_READS = 3  # cache hit, the double-check under the lock, and the log line

WORKER_ALLOCATE = "\t\t\t\tgetConf := false\n"

REFRESH_IF_EXPIRED = (
    "\t\t\t\t// Established channels do not need new credentials. A worker\n"
    "\t\t\t\t// opening an allocation after a long suspension does.\n"
    "\t\t\t\tif !refreshCreds(\"истечения параметров TURN\", true) {\n"
    "\t\t\t\t\tselect {\n"
    "\t\t\t\t\tcase <-time.After(sessionRetryDelay(nil)):\n"
    "\t\t\t\t\t\tcontinue\n"
    "\t\t\t\t\tcase <-ctx.Done():\n"
    "\t\t\t\t\t\treturn\n"
    "\t\t\t\t\t}\n"
    "\t\t\t\t}\n\n"
)

SHARED_FRESH = (
    "\t\tif expiredOnly {\n"
    "\t\t\tcredsMu.RLock()\n"
    "\t\t\tfresh := !creds.expired(time.Now())\n"
    "\t\t\tcredsMu.RUnlock()\n"
    "\t\t\tif fresh {\n"
    "\t\t\t\treturn true\n"
    "\t\t\t}\n"
    "\t\t}\n"
)

CACHE_FRESH = (
    "\t\tif expiredOnly {\n"
    "\t\t\tcredsMu.RLock()\n"
    "\t\t\tcache := getStreamCache(creds.CacheStreamID)\n"
    "\t\t\tactive := cache.creds.Link == creds.Slot && len(cache.creds.ServerAddrs) > 0\n"
    "\t\t\tcredsMu.RUnlock()\n"
    "\t\t\tcache.mutex.RLock()\n"
    "\t\t\tfresh := active && time.Now().Before(cache.creds.ExpiresAt.Round(0))\n"
    "\t\t\tcache.mutex.RUnlock()\n"
    "\t\t\tif fresh {\n"
    "\t\t\t\treturn true\n"
    "\t\t\t}\n"
    "\t\t}\n"
)


def adapt_cache(source):
    if WALL_EXPIRY in source and RAW_EXPIRY not in source.replace(WALL_EXPIRY, ""):
        return source
    if source.count(RAW_EXPIRY) != EXPIRY_READS:
        raise ValueError("Shared TURN credential cache changed; review the iOS relay credentials adapter")
    return source.replace(RAW_EXPIRY, WALL_EXPIRY)


def adapt_group(source):
    if CACHE_FRESH in source and REFRESH_IF_EXPIRED in source:
        return source
    if source.count(SHARED_FRESH) != 1:
        raise ValueError("Shared credential freshness check changed; review the iOS relay credentials adapter")
    source = source.replace(SHARED_FRESH, CACHE_FRESH, 1)
    if source.count(WORKER_ALLOCATE) != 1:
        raise ValueError("Shared worker allocate changed; review the iOS relay credentials adapter")
    return source.replace(WORKER_ALLOCATE, REFRESH_IF_EXPIRED + WORKER_ALLOCATE, 1)


if __name__ == "__main__":
    _, _, target = sys.argv
    group = Path(target) / "group.go"
    group.write_bytes(adapt_group(group.read_text(encoding="utf-8")).encode("utf-8"))
    cache = Path(target) / "creds.go"
    cache.write_bytes(adapt_cache(cache.read_text(encoding="utf-8")).encode("utf-8"))
