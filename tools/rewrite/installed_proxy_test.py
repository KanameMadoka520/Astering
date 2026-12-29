"""Check private IPv4 address selection without opening a socket."""

from unittest import TestCase, main

from installed_proxy import private_network


class PrivatePeerAddress(TestCase):
    def test_internal_bridge_pools(self):
        examples = {
            "172.16.0.2": "172.16.0.0/12",
            "172.31.255.250": "172.16.0.0/12",
            "192.168.192.2": "192.168.0.0/16",
            "10.12.0.7": "10.0.0.0/8",
        }
        for address, network in examples.items():
            with self.subTest(address=address):
                self.assertEqual(str(private_network(address)), network)

    def test_reject_other_networks_and_reserved_addresses(self):
        for address in (
            "127.0.0.1", "169.254.1.1", "::1", "192.0.2.1", "0.0.0.0",
            "172.32.0.1", "172.15.0.9", "192.168.0.0", "10.255.255.255",
        ):
            with self.subTest(address=address), self.assertRaises(ValueError):
                private_network(address)


if __name__ == "__main__":
    main()
