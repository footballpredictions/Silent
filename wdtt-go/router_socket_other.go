//go:build !linux

package main

import "net"

func configureRouterReceiver(_ *net.UDPConn) {}

func (d *Dispatcher) startRouterWriter() bool { return false }
