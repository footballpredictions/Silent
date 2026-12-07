"""Apply the reviewed iOS lifecycle changes to the shared WDTT client.

The shared client already closes the session pipe, cancels the session when
the TURN renewal fails and releases the relay with a grace period. iOS adds
what its tunnel extension needs on top:

  * a small per-worker packet queue (the extension has a tight memory limit);
  * a DTLS idle guard, because iOS suspends the process and the socket
    outlives the connection;
  * one owner for the TURN relay and its socket across Allocate;
  * a STUN/NAT identity check in the same window as DTLS keepalive, plus an
    immediate check on wake (a physical interface change invalidates the UDP
    socket but leaves the WireGuard device running);
  * useful diagnostics when a write or a relay fails.

Every replacement is anchored on the current shared source. If the shared
client changes, the adapter stops instead of producing a broken engine.
"""
from pathlib import Path
import re
import sys


def adapt(source):
    def replace_once(old, new, what):
        nonlocal source
        if source.count(old) != 1:
            raise ValueError(f"Shared WDTT {what} changed; review the iOS lifecycle adapter: " + old.splitlines()[0])
        source = source.replace(old, new, 1)

    source, count = re.subn(r"workerSendBuf\s*=\s*2048", "workerSendBuf = 64", source)
    if count != 1:
        raise ValueError("Shared WDTT worker queue changed")

    # --- TURN transport: one owner for the relay and its socket ---
    replace_once(
        "\tturnConn, err := dialUDPTURN(ctx, endpoint)\n"
        "\tif err != nil {\n"
        "\t\treturn false, err\n"
        "\t}\n"
        "\tcloseTransport := sync.OnceFunc(func() { _ = turnConn.Close() })\n"
        "\tdefer closeTransport()\n",
        "\tturnConn, err := dialUDPTURN(ctx, endpoint)\n"
        "\tif err != nil {\n"
        "\t\treturn false, err\n"
        "\t}\n"
        "\tactivity := &iosSessionActivity{}\n"
        "\ttransport := newIOSTURNTransport(turnConn)\n"
        "\tdefer transport.close()\n"
        "\tstopTransport := context.AfterFunc(sessCtx, transport.close)\n"
        "\tdefer stopTransport()\n",
        "transport setup",
    )

    # Pion reports failed renewals through its logger. On iOS the session
    # context already owns the transport, so the logger only cancels.
    # The field is aligned in a column on purpose: the lifecycle test finds the
    # factory by this exact spelling and builds its own logger hook from it.
    replace_once(
        "\t\tLoggerFactory: &turnRenewalLogger{closeSession: sync.OnceFunc(func() {\n"
        "\t\t\tif sessCtx.Err() == nil {\n"
        "\t\t\t\tlog.Printf(\"[ВОРКЕР #%d] TURN: продление канала не подтверждено, выполняем переподключение\", sessionID)\n"
        "\t\t\t\tsessCancel()\n"
        "\t\t\t}\n"
        "\t\t})},\n"
        "\t\tNet: mobileNet{},\n",
        "\t\tLoggerFactory:          &iosTURNLoggerFactory{ctx: sessCtx, cancel: sessCancel, sessionID: sessionID},\n"
        "\t\tNet:                    mobileNet{},\n",
        "TURN logger",
    )

    # Cancel STUN transactions with the session.
    replace_once(
        "\tdefer tc.Close()\n",
        "\tdefer tc.Close()\n"
        "\tstopTransactions := context.AfterFunc(sessCtx, tc.Close)\n"
        "\tdefer stopTransactions()\n",
        "TURN client close",
    )

    # The cancel grace in the shared client closes the socket and the TURN
    # client; on iOS both belong to the transport.
    replace_once(
        "\t\t\tcase <-timer.C:\n"
        "\t\t\t\tcloseTransport()\n"
        "\t\t\t\ttc.Close()\n",
        "\t\t\tcase <-timer.C:\n"
        "\t\t\t\ttransport.close()\n"
        "\t\t\t\ttc.Close()\n",
        "allocate cancel grace",
    )

    # Attach the allocated relay to the transport instead of closing them apart.
    replace_once(
        "\tcloseRelay := sync.OnceFunc(func() {\n"
        "\t\tif relay.Close() == nil {\n"
        "\t\t\t// Pion sends the zero-lifetime Refresh asynchronously. Leave its\n"
        "\t\t\t// socket and transaction timer alive for retransmissions.\n"
        "\t\t\ttime.Sleep(relayReleaseGrace)\n"
        "\t\t}\n"
        "\t\tstats.allocatedRelays.Add(-1)\n"
        "\t})\n"
        "\tdefer closeRelay()\n"
        "\tif err := ctx.Err(); err != nil {\n"
        "\t\treturn false, err\n"
        "\t}\n"
        "\t// Closing the relay sends TURN Refresh(LIFETIME=0) over the live socket.\n"
        "\tstopAllocatedTransport := context.AfterFunc(sessCtx, func() {\n"
        "\t\tcloseRelay()\n"
        "\t\ttc.Close()\n"
        "\t\tcloseTransport()\n"
        "\t})\n"
        "\tdefer stopAllocatedTransport()\n",
        "\tif !transport.attach(relay) {\n"
        "\t\tstats.allocatedRelays.Add(-1)\n"
        "\t\treturn false, sessCtx.Err()\n"
        "\t}\n"
        "\tdefer func() {\n"
        "\t\tif relay.Close() == nil {\n"
        "\t\t\t// Pion sends the zero-lifetime Refresh asynchronously. Leave its\n"
        "\t\t\t// socket and transaction timer alive for retransmissions.\n"
        "\t\t\ttime.Sleep(relayReleaseGrace)\n"
        "\t\t}\n"
        "\t\tstats.allocatedRelays.Add(-1)\n"
        "\t}()\n"
        "\tif err := ctx.Err(); err != nil {\n"
        "\t\treturn false, err\n"
        "\t}\n",
        "relay ownership",
    )

    # --- Relay diagnostics: record the real failure before it cancels DTLS ---
    replace_once(
        "\t\t\tn, _, readErr := relay.ReadFrom(buf)\n"
        "\t\t\tif readErr != nil {\n"
        "\t\t\t\treturn\n",
        "\t\t\tn, _, readErr := relay.ReadFrom(buf)\n"
        "\t\t\tif readErr != nil {\n"
        "\t\t\t\tif sessCtx.Err() == nil {\n"
        "\t\t\t\t\tlog.Printf(\"[ВОРКЕР #%d] Ошибка TURN Reader: %v\", sessionID, readErr)\n"
        "\t\t\t\t}\n"
        "\t\t\t\treturn\n",
        "relay reader",
    )
    replace_once(
        "\t\t\tif _, writeErr := pipeA.WriteTo(payload, peer); writeErr != nil {\n"
        "\t\t\t\treturn\n",
        "\t\t\tif _, writeErr := pipeA.WriteTo(payload, peer); writeErr != nil {\n"
        "\t\t\t\tif sessCtx.Err() != nil {\n"
        "\t\t\t\t\treturn\n"
        "\t\t\t\t}\n"
        "\t\t\t\treturn\n",
        "pipe writer guard",
    )
    replace_once(
        "\t\t\tif _, writeErr := relay.WriteTo(out, peer); writeErr != nil {\n"
        "\t\t\t\treturn\n",
        "\t\t\tif _, writeErr := relay.WriteTo(out, peer); writeErr != nil {\n"
        "\t\t\t\tif sessCtx.Err() == nil {\n"
        "\t\t\t\t\tlog.Printf(\"[ВОРКЕР #%d] Ошибка TURN Writer: %v\", sessionID, writeErr)\n"
        "\t\t\t\t}\n"
        "\t\t\t\treturn\n",
        "relay writer",
    )

    # Closing a session closes its pipe while a dispatcher write may be in
    # flight. That cancellation is not a transport failure: leave quietly.
    replace_once(
        "\t\t\t\tif writeErr != nil {\n"
        "\t\t\t\t\tlog.Printf(\"[ВОРКЕР #%d] Ошибка Writer: %v\", sessionID, writeErr)\n",
        "\t\t\t\tif writeErr != nil {\n"
        "\t\t\t\t\tif sessCtx.Err() != nil {\n"
        "\t\t\t\t\t\treturn\n"
        "\t\t\t\t\t}\n"
        "\t\t\t\t\tlog.Printf(\"[ВОРКЕР #%d] Ошибка Writer: %v\", sessionID, writeErr)\n",
        "dispatcher writer guard",
    )

    # --- DTLS: keep the handshake raw, wrap it right after it succeeds ---
    replace_once(
        "\tdtlsConn, err := dtls.Client(pipeB, peer, dtlsCfg)\n"
        "\tif err != nil {\n"
        "\t\t<-handshakeSem\n"
        "\t\treturn false, fmt.Errorf(\"DTLS клиент: %w\", err)\n"
        "\t}\n"
        "\tdefer dtlsConn.Close()\n",
        "\trawDTLSConn, err := dtls.Client(pipeB, peer, dtlsCfg)\n"
        "\tif err != nil {\n"
        "\t\t<-handshakeSem\n"
        "\t\treturn false, fmt.Errorf(\"DTLS клиент: %w\", err)\n"
        "\t}\n"
        "\tdefer rawDTLSConn.Close()\n",
        "DTLS client",
    )
    replace_once("\terr = dtlsConn.HandshakeContext(hctx)\n",
                 "\terr = rawDTLSConn.HandshakeContext(hctx)\n",
                 "DTLS handshake")
    replace_once(
        "\tlog.Printf(\"[ВОРКЕР #%d] [DTLS] Соединение установлено ✓\", sessionID)\n\n"
        "\t// Запрос конфига\n",
        "\tlog.Printf(\"[ВОРКЕР #%d] [DTLS] Соединение установлено ✓\", sessionID)\n"
        "\t// Every application write goes through the same idle guard.\n"
        "\tdtlsConn := newIOSDTLSConn(rawDTLSConn, func() {\n"
        "\t\tlog.Printf(\"[ВОРКЕР #%d] DTLS: срок простоя канала истёк, новое рукопожатие\", sessionID)\n"
        "\t\tsessCancel()\n"
        "\t})\n\n"
        "\tstopDTLS := context.AfterFunc(sessCtx, func() { _ = pipeB.Close() })\n"
        "\tdefer stopDTLS()\n\n"
        "\t// Запрос конфига\n",
        "DTLS wrap",
    )

    # --- Keepalive: say why the channel closes ---
    for payload, label in (("ping", "Keepalive"),
                           ("getconfPayload(localPort, deviceID, password)", "Access-check")):
        old = (f"\t\t\t\tif _, err := dtlsConn.Write({payload}); err != nil {{\n"
               "\t\t\t\t\treturn\n")
        new = (f"\t\t\t\tif _, err := dtlsConn.Write({payload}); err != nil {{\n"
               "\t\t\t\t\tif sessCtx.Err() != nil {\n"
               "\t\t\t\t\t\treturn\n"
               "\t\t\t\t\t}\n"
               f"\t\t\t\t\tlog.Printf(\"[ВОРКЕР #%d] {label}: запись не прошла, канал закрывается\", sessionID)\n"
               "\t\t\t\t\treturn\n")
        replace_once(old, new, f"{label} write")

    # --- Dispatcher slot: ready marker and release on session end ---
    replace_once(
        "\td.Register(slot)\n"
        "\tstats.IncActive()\n"
        "\tdefer func() {\n"
        "\t\td.Unregister(slot)\n"
        "\t\tstats.DecActive()\n"
        "\t}()\n",
        "\td.Register(slot)\n"
        "\tstats.IncActive()\n"
        "\tactivity.markReady()\n"
        "\tremoveSlot := sync.OnceFunc(func() {\n"
        "\t\td.Unregister(slot)\n"
        "\t\tstats.DecActive()\n"
        "\t})\n"
        "\tstopSlot := context.AfterFunc(sessCtx, removeSlot)\n"
        "\tdefer stopSlot()\n"
        "\tdefer removeSlot()\n",
        "dispatcher slot",
    )
    replace_once(
        "\t\t\tkind, ctrlErr := ClassifyControlPayload(pkt[:n])\n",
        "\t\t\tactivity.markReceived()\n"
        "\t\t\tkind, ctrlErr := ClassifyControlPayload(pkt[:n])\n",
        "reader activity",
    )

    # --- Keepalive goroutine: iOS binding and NAT checks instead of plain STUN ---
    begin = source.index("\tgo func() {", source.index("// Keepalive goroutine (TURN binding request)"))
    end = source.index("\n\t// Relay ↔ Pipe proxy", begin)
    source = source[:begin] + '''\tgo func() {
\t\tdefer sessionWg.Done()
\t\trunIOSBindingChecks(sessCtx, sessionID, func() (net.Addr, error) {
\t\t\tstarted := time.Now()
\t\t\taddress, probeErr := tc.SendBindingRequest()
\t\t\tif quality != nil {
\t\t\t\tquality.observe(time.Since(started), probeErr, time.Now())
\t\t\t}
\t\t\treturn address, probeErr
\t\t}, sessCancel, activity, func() error { return refreshIOSTURNRelay(relay) })
\t}()
''' + source[end:]

    return source


if __name__ == "__main__":
    Path(sys.argv[2]).write_text(adapt(Path(sys.argv[1]).read_text(encoding="utf-8")), encoding="utf-8")
