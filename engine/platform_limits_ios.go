//go:build ios

package main

// Match arm64 Android's group size and worker step. Memory in the extension
// is bounded by the launch-time reserve check and by the handshake cap, not
// by how slowly workers are started: a 500 ms step made seven groups of
// nine take about half a minute to reach the target.
func platformLimits() (workersPerGroup int, returnChBuf int, handshakeCap int, writeLoops int, workerStaggerMs int, groupHandoffMs int) {
	return 9, 2048, 12, 4, 100, 2000
}
