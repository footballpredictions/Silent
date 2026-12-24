package main

import (
	"log"
	"net"

	"golang.org/x/sys/unix"
)

func configureRouterReceiver(udp *net.UDPConn) {
	raw, err := udp.SyscallConn()
	if err != nil {
		return
	}
	var actual int
	err = raw.Control(func(fd uintptr) {
		size, err := unix.GetsockoptInt(int(fd), unix.SOL_SOCKET, unix.SO_RCVBUF)
		if err != nil {
			return
		}
		actual = size
		// Linux doubles the requested buffer and may silently cap SO_RCVBUF.
		// Give only the local listener a 2 MiB floor, leaving system limits alone.
		const minimum = 2 * 1024 * 1024
		if actual >= minimum {
			return
		}
		if unix.SetsockoptInt(int(fd), unix.SOL_SOCKET, unix.SO_RCVBUFFORCE, minimum/2) != nil {
			return
		}
		actual, _ = unix.GetsockoptInt(int(fd), unix.SOL_SOCKET, unix.SO_RCVBUF)
	})
	if err == nil && actual > 0 {
		log.Printf("[ДИСП] Приёмный буфер: %d КиБ", actual/1024)
	}
}
