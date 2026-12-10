//go:build linux || android

package main

import (
	"errors"
	"net"
	"sync/atomic"
	"syscall"
	"time"
)

var bindPhysicalSocket func(fd uintptr, network uint64) error

func physicalNetworkDialer(timeout time.Duration, network *atomic.Uint64) net.Dialer {
	return net.Dialer{Timeout: timeout, Control: func(_, _ string, socket syscall.RawConn) error {
		handle := network.Load()
		if handle == 0 {
			return nil
		}
		if bindPhysicalSocket == nil {
			return errors.New("physical network binding unavailable")
		}
		var bindErr error
		if err := socket.Control(func(fd uintptr) { bindErr = bindPhysicalSocket(fd, handle) }); err != nil {
			return err
		}
		return bindErr
	}}
}
