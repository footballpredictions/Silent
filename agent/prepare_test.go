package main

import "testing"

func TestPrepareReportNamesTheConfigResult(t *testing.T) {
	got := prepareReport("done", true)
	if got["line"] != "конфиги получены" || got["configs"] != true {
		t.Fatal(got)
	}
	miss := prepareReport("done", false)
	if miss["line"] != "конфиги не получены" || miss["phase"] != "done" {
		t.Fatal(miss)
	}
	if prepareReport("running", false)["line"] != "" {
		t.Fatal(prepareReport("running", false))
	}
}

func TestUsableTransportConfigRequiresACompletePayload(t *testing.T) {
	if !usableTransportConfig([]byte(`{"wdtt_password":"secret","server_ip":"89.125.188.100","server_port":56000,"device_id":"dev"}`)) {
		t.Fatal("complete payload")
	}
	if usableTransportConfig([]byte(`{"wdtt_password":"secret","server_ip":"not-an-ip","server_port":56000,"device_id":"dev"}`)) {
		t.Fatal("address")
	}
}
