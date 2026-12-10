//go:build android && cgo

package main

/*
#cgo LDFLAGS: -landroid
#include <android/multinetwork.h>
*/
import "C"

func init() {
	bindPhysicalSocket = func(fd uintptr, network uint64) error {
		result, err := C.android_setsocknetwork(C.net_handle_t(network), C.int(fd))
		if result < 0 {
			return err
		}
		return nil
	}
}
