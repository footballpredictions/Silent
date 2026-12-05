"""Pause TURN 486 on the server that rejected, and let the other servers continue."""
from pathlib import Path
import sys


def adapt_session(source):
    old_wait = "waitTurnAllocate(ctx, creds.User)"
    new_wait = "waitTurnAllocate(ctx, remoteAddress)"
    old_pause = "pauseForQuota(creds.User, time.Now(), allocateQuotaCooldown)"
    new_pause = "pauseForQuota(remoteAddress, time.Now(), allocateQuotaCooldown)"
    if old_wait not in source and "allocateTURN(ctx, remoteAddress," in source:
        return source
    if source.count(old_wait) != 1 or source.count(old_pause) != 1:
        raise ValueError("pinned TURN 486 calls changed")
    source = source.replace(old_wait, new_wait, 1).replace(old_pause, new_pause, 1)
    needle = "shortTurnUser(creds.User))"
    if source.count(needle) != 1:
        raise ValueError("pinned 486 log changed")
    start = source.rfind("\n", 0, source.index(needle)) + 1
    end = source.index("\n", source.index(needle))
    replacement = (
        '\t\t\t\tlog.Printf("[TURN] Сервер %s ограничил новые каналы (486). '
        'Повтор на этом TURN-сервере не раньше чем через 60 с", quotaKey(remoteAddress))'
    )
    return source[:start] + replacement + source[end:]


OLD_QUOTA_KEY = """func quotaKey(account string) string {
	if account == "" {
		return "*"
	}
	return account
}"""

NEW_QUOTA_KEY = """func quotaKey(account string) string {
	host, _, err := net.SplitHostPort(account)
	if err != nil || host == "" {
		if account == "" {
			return "*"
		}
		return account
	}
	return host
}"""


def adapt_gate(source):
    if "func quotaKey(" not in source and "func (s *allocateScheduler) forServer(" in source:
        return source
    if source.count(OLD_QUOTA_KEY) != 1:
        raise ValueError("pinned TURN quota key changed")
    source = source.replace(OLD_QUOTA_KEY, NEW_QUOTA_KEY, 1)
    if '\n\t"net"\n' not in source:
        source = source.replace('import (\n\t"context"\n', 'import (\n\t"context"\n\t"net"\n', 1)
    return source


if __name__ == "__main__":
    session = Path(sys.argv[1])
    gate = Path(sys.argv[2])
    session.write_bytes(adapt_session(session.read_text(encoding="utf-8")).encode("utf-8"))
    gate.write_bytes(adapt_gate(gate.read_text(encoding="utf-8")).encode("utf-8"))
