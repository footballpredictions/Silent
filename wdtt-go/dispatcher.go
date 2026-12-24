package main

import (
	"context"
	"log"
	"net"
	"os"
	"sync"
	"sync/atomic"
	"time"
)

var pktPool = sync.Pool{
	New: func() interface{} {
		return make([]byte, 2048)
	},
}

func getPktBuf(size int) []byte {
	b := pktPool.Get().([]byte)
	if cap(b) < size {
		b = make([]byte, size)
	}
	return b[:size]
}

func putPktBuf(b []byte) {
	if cap(b) < 2048 {
		return
	}
	pktPool.Put(b[:cap(b)])
}

const (
	// Anti-stall (Telegram video/files): chunk=2 давал старт ок, но паузы mid-flow
	// (reorder/jitter + drop → TCP RTO). chunk=8 + длиннее retry + больше SendCh.
	returnChBuf      = 16384
	writeLoopWorkers = 8
	uploadRetryMs    = 50
	chunkSize        = 8
)

type WorkerSlot struct {
	ID        int
	SendCh    chan []byte
	urgent    chan []byte
	spill     chan []byte
	urgentRun int
}

type Dispatcher struct {
	localConn  net.PacketConn
	clientAddr atomic.Pointer[net.Addr]
	workers    atomic.Pointer[[]*WorkerSlot]
	mu         sync.Mutex
	rrIndex    int
	rrCount    int
	chunkSeq   int // чередование групп (разные хеши/TURN), не подряд 0..8 одной группы
	ReturnCh   chan []byte
	ctx        context.Context
	cancel     context.CancelFunc
	wg         sync.WaitGroup
	stats      *Stats
	router     *routerDispatch
}

// pickWorkerIndex — следующий chunk на другом слоте (stride), без привязки к порядку Register.
// При параллельной волне воркеры регистрируются вперемешку — group×9 stride был бы неверным.
func pickWorkerIndex(seq, nw int) int {
	if nw <= 0 {
		return 0
	}
	// 11 is prime, but a pool of 11/22/... ready workers shares that
	// divisor. The old stride then selected only nw/11 relays (and ACKs
	// pinned downloads there). Use Android's sequential walk for those
	// pool sizes, retaining the existing interleave everywhere else.
	stride := 11
	if nw%stride == 0 {
		stride = 1
	}
	return ((seq % nw) * stride) % nw
}

func NewDispatcher(ctx context.Context, localConn net.PacketConn, stats *Stats) *Dispatcher {
	dctx, dcancel := context.WithCancel(ctx)
	d := &Dispatcher{
		localConn: localConn,
		router:    newRouterDispatch(stats, localConn),
		ReturnCh:  make(chan []byte, returnChBuf),
		ctx:       dctx,
		cancel:    dcancel,
		stats:     stats,
	}

	empty := make([]*WorkerSlot, 0)
	d.workers.Store(&empty)

	d.wg.Add(1)
	go d.readLoop()
	desktopWriters := d.router != nil && os.Getenv("SV_WDTT_ROUTER_WRITERS") == "8"
	if desktopWriters || !d.startRouterWriter() {
		d.wg.Add(writeLoopWorkers)
		for i := 0; i < writeLoopWorkers; i++ {
			go d.writeLoop()
		}
		if desktopWriters {
			log.Printf("[ДИСП] Запись в WireGuard: %d горутин", writeLoopWorkers)
		}
		log.Printf("[ДИСП] profile: chunk=%d writers=%d returnCh=%d (Telegram latency experiment)", chunkSize, writeLoopWorkers, returnChBuf)
	}
	return d
}

func (d *Dispatcher) Shutdown() {
	d.cancel()
	// Cancellation alone does not unblock an idle UDP ReadFrom.
	_ = d.localConn.Close()
	d.wg.Wait()
}

func (d *Dispatcher) Register(w *WorkerSlot) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.router != nil {
		w.urgent = make(chan []byte, 32)
		w.spill = d.router.spill
	}
	oldWorkers := d.workers.Load()
	newWorkers := make([]*WorkerSlot, len(*oldWorkers)+1)
	copy(newWorkers, *oldWorkers)
	newWorkers[len(*oldWorkers)] = w
	d.workers.Store(&newWorkers)
	log.Printf("[ДИСП] Воркер #%d зарегистрирован (всего: %d)", w.ID, len(newWorkers))
}

func (d *Dispatcher) Unregister(slot *WorkerSlot) {
	d.mu.Lock()
	defer d.mu.Unlock()
	oldWorkers := d.workers.Load()
	newWorkers := make([]*WorkerSlot, 0, len(*oldWorkers))
	for _, w := range *oldWorkers {
		if w != slot {
			newWorkers = append(newWorkers, w)
		}
	}
	d.workers.Store(&newWorkers)
	log.Printf("[ДИСП] Воркер #%d отключён (осталось: %d)", slot.ID, len(newWorkers))
}

// readLoop читает WireGuard-пакеты и распределяет по workers chunk'ами.
//
// Логика: отправляем chunkSize подряд пакетов в один worker, потом переходим
// к следующему. Если текущий worker перегружен (канал полный) — немедленно
// ищем свободный worker и начинаем новый chunk на нём.
// При полной загрузке — короткий retry, затем drop (как Android): блокировка
// readLoop останавливает ACK/отдачу → YouTube и TCP замирают.
func (d *Dispatcher) readLoop() {
	defer d.wg.Done()

	for {
		if err := d.ctx.Err(); err != nil {
			return
		}

		pkt := getPktBuf(2048)

		n, err := d.readPacket(pkt)
		if err != nil {
			putPktBuf(pkt)
			if d.ctx.Err() != nil {
				return
			}
			time.Sleep(10 * time.Millisecond)
			continue
		}
		pkt = pkt[:n]

		atomic.AddInt64(&d.stats.TotalBytesUp, int64(n))

		workersPtr := d.workers.Load()
		if workersPtr == nil || len(*workersPtr) == 0 {
			putPktBuf(pkt)
			continue
		}

		ws := *workersPtr
		if d.router != nil {
			d.router.enqueue(ws, pkt)
			continue
		}
		nw := len(ws)

		sent := false
		if d.rrCount == 0 {
			d.rrIndex = pickWorkerIndex(d.chunkSeq, nw)
		}
		idx := d.rrIndex % nw

		w := ws[idx]
		select {
		case w.SendCh <- pkt:
			sent = true
			d.rrCount++
			if d.rrCount >= chunkSize {
				d.chunkSeq++
				d.rrCount = 0
			}
		default:
			for i := 1; i < nw; i++ {
				altIdx := (idx + i) % nw
				select {
				case ws[altIdx].SendCh <- pkt:
					sent = true
					d.rrIndex = altIdx
					d.rrCount = 1
					d.chunkSeq++
				default:
				}
				if sent {
					break
				}
			}
		}

		if !sent {
			// Раньше retry только в rrIndex — при полном канале одного воркера пакет
			// дропался, хотя соседние свободны → TCP RTO («старт → пауза → ок»).
			deadline := time.Now().Add(uploadRetryMs * time.Millisecond)
			for time.Now().Before(deadline) && !sent {
				for i := 0; i < nw && !sent; i++ {
					alt := ws[(idx+i)%nw]
					select {
					case alt.SendCh <- pkt:
						sent = true
						d.rrIndex = (idx + i) % nw
						d.rrCount = 1
						d.chunkSeq++
					default:
					}
				}
				if sent {
					break
				}
				select {
				case <-d.ctx.Done():
					putPktBuf(pkt)
					return
				case <-time.After(2 * time.Millisecond):
				}
			}
			if !sent {
				d.chunkSeq++
				d.rrCount = 0
				putPktBuf(pkt)
			}
		}
	}
}

func (d *Dispatcher) writeLoop() {
	defer d.wg.Done()

	for {
		select {
		case <-d.ctx.Done():
			return
		case pkt := <-d.ReturnCh:
			addrPtr := d.clientAddr.Load()
			if addrPtr == nil {
				putPktBuf(pkt)
				continue
			}
			addr := *addrPtr
			if _, err := d.localConn.WriteTo(pkt, addr); err != nil {
				if d.ctx.Err() != nil {
					putPktBuf(pkt)
					return
				}
			}
			atomic.AddInt64(&d.stats.TotalBytesDown, int64(len(pkt)))
			putPktBuf(pkt)
		}
	}
}
