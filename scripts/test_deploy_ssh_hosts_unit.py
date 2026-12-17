"""Куда стучится deploy SSH: публичный Улей, затем шлюз WG."""
from __future__ import annotations

import sys
from pathlib import Path

import paramiko

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _deploy_common import _ssh_client, ssh_hosts  # noqa: E402


def test_ssh_hosts_hive_then_tunnel():
    hosts = ssh_hosts("89.125.188.100")
    assert hosts[0] == "89.125.188.100"
    assert "10.66.66.1" in hosts
    assert hosts.index("10.66.66.1") > 0


def test_ssh_hosts_no_dup_when_already_tunnel():
    hosts = ssh_hosts("10.66.66.1")
    assert hosts == ["10.66.66.1"]


def test_jump_hosts_default_worker_cells():
    from _deploy_common import jump_hosts

    hosts = jump_hosts("")
    assert hosts[0] == "87.58.213.193"
    assert "78.17.74.27" in hosts
    assert "192.177.26.38" not in hosts


def test_jump_hosts_custom_list():
    from _deploy_common import jump_hosts

    assert jump_hosts(" 1.2.3.4 , 1.2.3.4, 5.6.7.8 ") == ["1.2.3.4", "5.6.7.8"]


def test_pinned_tunnel_accepts_only_hive_identity():
    keys = paramiko.HostKeys()
    hive = paramiko.RSAKey.generate(1024)
    cell = paramiko.RSAKey.generate(1024)
    keys.add("89.125.188.100", hive.get_name(), hive)
    keys.add("10.66.66.1", cell.get_name(), cell)

    client = _ssh_client("10.66.66.1", keys, identity="89.125.188.100")
    assert client.get_host_keys().check("10.66.66.1", hive)
    assert not client.get_host_keys().check("10.66.66.1", cell)


def test_unknown_jump_is_rejected():
    try:
        _ssh_client("87.58.213.193", paramiko.HostKeys())
    except paramiko.SSHException as error:
        assert "Missing SSH host key" in str(error)
    else:
        raise AssertionError("an unpinned jump host was accepted")


if __name__ == "__main__":
    test_ssh_hosts_hive_then_tunnel()
    test_ssh_hosts_no_dup_when_already_tunnel()
    test_jump_hosts_default_worker_cells()
    test_jump_hosts_custom_list()
    test_pinned_tunnel_accepts_only_hive_identity()
    test_unknown_jump_is_rejected()
    print("ok")
