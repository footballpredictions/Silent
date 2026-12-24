package main

import (
	"errors"
	"log"
	"net"
	"sync/atomic"

	"golang.org/x/net/ipv4"
	"golang.org/x/sys/unix"
)

const routerWriteBatchSize = 16

type routerBatchWrite func([]ipv4.Message, int) (int, error)

func (d *Dispatcher) startRouterWriter() bool {
	if d.router == nil || d.router.udp == nil {
		return false
	}
	udp := d.router.udp
	local := udp.LocalAddr().(*net.UDPAddr)
	if !local.IP.IsLoopback() || local.IP.To4() == nil {
		return false
	}
	d.wg.Add(1)
	go d.writeRouterLoop(ipv4.NewPacketConn(udp).WriteBatch)
	log.Printf("[ДИСП] Пакетная запись: до %d датаграмм", routerWriteBatchSize)
	return true
}

func (d *Dispatcher) writeRouterLoop(writeBatch routerBatchWrite) {
	defer d.wg.Done()

	var packets [routerWriteBatchSize][]byte
	var messages [routerWriteBatchSize]ipv4.Message
	var buffers [routerWriteBatchSize][1][]byte
	for i := range messages {
		messages[i].Buffers = buffers[i][:]
	}
	for {
		select {
		case <-d.ctx.Done():
			return
		case packets[0] = <-d.ReturnCh:
		}
		// Send a lone datagram immediately. There is no timer waiting for a batch.
		n := 1
	drain:
		for n < len(packets) {
			select {
			case packets[n] = <-d.ReturnCh:
				n++
			default:
				break drain
			}
		}
		if addr := d.clientAddr.Load(); addr != nil && d.ctx.Err() == nil {
			if !d.sendRouterBatch(packets[:n], messages[:n], *addr, writeBatch) {
				writeBatch = nil
			}
		}
		for i, packet := range packets[:n] {
			putPktBuf(packet)
			packets[i] = nil
			buffers[i][0] = nil
			messages[i].Addr = nil
		}
	}
}

func (d *Dispatcher) sendRouterBatch(packets [][]byte, messages []ipv4.Message, addr net.Addr, writeBatch routerBatchWrite) bool {
	sent := 0
	if writeBatch != nil && len(packets) > 1 {
		for i, packet := range packets {
			messages[i].Buffers[0] = packet
			messages[i].Addr = addr
		}
		n, err := writeBatch(messages, 0)
		// The kernel can accept only a prefix. Retry only the remainder.
		sent = max(0, n)
		if errors.Is(err, unix.ENOSYS) || errors.Is(err, unix.EOPNOTSUPP) ||
			errors.Is(err, unix.EPERM) || errors.Is(err, unix.EACCES) {
			writeBatch = nil
			log.Print("[ДИСП] Пакетная запись недоступна")
		}
	}
	var bytes int64
	for _, packet := range packets[:sent] {
		bytes += int64(len(packet))
	}
	for _, packet := range packets[sent:] {
		n, err := d.localConn.WriteTo(packet, addr)
		if err == nil {
			bytes += int64(n)
		} else if d.ctx.Err() != nil {
			break
		}
	}
	atomic.AddInt64(&d.stats.TotalBytesDown, bytes)
	return writeBatch != nil
}
