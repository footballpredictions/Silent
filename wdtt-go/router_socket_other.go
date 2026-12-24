//go:build !linux

package main

import "net"

func configureRouterReceiver(_ *net.UDPConn) {}
