"""Use wall time and refresh the group's TURN credentials before reallocating on iOS."""
from pathlib import Path
import sys


def replace(source, before, after, count=1):
    if source.count(before) != count:
        raise ValueError("Shared TURN credentials changed: " + before.splitlines()[0])
    return source.replace(before, after)


def adapt_group(source):
    source = replace(source, "refreshCreds := func(reason string) bool {",
                     "refreshCreds := func(reason string, expiredOnly bool) bool {")
    source = replace(source, "\t\tnow := time.Now().Unix()\n", '''\t\tif ctx.Err() != nil {
\t\t\treturn false
\t\t}
\t\tcache := getStreamCache(credStreamID)
\t\tif expiredOnly {
\t\t\tcache.mutex.RLock()
\t\t\tfresh := cache.creds.Link == hash && len(cache.creds.ServerAddrs) > 0 && time.Now().Before(cache.creds.ExpiresAt.Round(0))
\t\t\tcache.mutex.RUnlock()
\t\t\tif fresh {
\t\t\t\treturn true
\t\t\t}
\t\t}
\t\tnow := time.Now().Unix()
''')
    source = replace(source, "last > 0 && now-last < 15", "last > 0 && now >= last && now-last < 15")
    backoff = '\t\t\tlog.Printf("[TURN] Креды уже обновлялись %d сек назад, ждём следующий retry (%s)", now-last, reason)\n'
    source = replace(source, backoff, "\t\t\tif !expiredOnly {\n\t" + backoff + "\t\t\t}\n")
    source = replace(source, '''\t\t\treturn true
\t\t}

\t\tgetStreamCache(credStreamID).invalidate(credStreamID)
''', '''\t\t\treturn !expiredOnly
\t\t}

\t\t// A failed fetch also cools down the entire group.
\t\tdefer func() { lastCredRefresh.Store(time.Now().Unix()) }()
\t\tcache.invalidate(credStreamID)
''')
    source = replace(source, "\t\tlastCredRefresh.Store(time.Now().Unix())\n", "")
    source = replace(source,
                     'log.Printf("[TURN] Креды обновлены после %s, TURN urls=%d", reason, len(urls))',
                     'log.Printf("[ГРУППА #%d] Параметры TURN обновлены перед новым выделением канала", groupID)')
    source = replace(source, '\t\t\t\tgetConf := false\n', '''\t\t\t\t// Established channels do not need new credentials. A worker
\t\t\t\t// opening an allocation after a long suspension does.
\t\t\t\tif !refreshCreds("истечения параметров TURN", true) {
\t\t\t\t\tselect {
\t\t\t\t\tcase <-time.After(sessionRetryDelay(nil)):
\t\t\t\t\t\tcontinue
\t\t\t\t\tcase <-ctx.Done():
\t\t\t\t\t\treturn
\t\t\t\t\t}
\t\t\t\t}

\t\t\t\tgetConf := false
''')
    for reason in ("TURN Allocate attribute-not-found", "TURN allocation error"):
        source = replace(source, f'refreshCreds("{reason}")', f'refreshCreds("{reason}", false)')
    return source


def adapt_cache(source):
    # time.Time's monotonic component can stop advancing during system sleep.
    return replace(source, "cache.creds.ExpiresAt)", "cache.creds.ExpiresAt.Round(0))", count=3)


if __name__ == "__main__":
    shared, target = map(Path, sys.argv[1:])
    for name, adapt in (("group.go", adapt_group), ("creds.go", adapt_cache)):
        (target / name).write_text(adapt((shared / name).read_text(encoding="utf-8")), encoding="utf-8")
