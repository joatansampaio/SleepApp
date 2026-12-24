"""Run with python3 -m unittest discover -s test."""
import sys
import unittest
import zlib
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import native_status as n


class FakeBed:
    def __init__(self, *responses):
        self.responses = iter(responses)
        self.requests = []

    async def ask(self, node, func, sub, data):
        self.requests.append((node, func, sub, data))
        reply, payload = next(self.responses)
        return n.b.encode(node - 1, func | 128, reply, payload)


class NativeStatus(unittest.IsolatedAsyncioTestCase):
    async def test_status(self):
        bed = FakeBed((0, bytes([3, 2, 4, 0])), (15, b""))
        before = n.b.ALLOWED.copy()
        self.assertEqual(n.describe(b"SYST", await n.read_key(bed, b"SYST")),
                         "Wi-Fi searching, internet connecting, server disconnected")
        with self.assertRaises(n.StatusRejected):
            await n.read_key(bed, b"SWSI")
        with self.assertRaises(ValueError):
            await n.read_key(bed, b"SWSS")
        self.assertEqual(n.b.ALLOWED, before)
        self.assertEqual(bed.requests, [(82, 28, 0, b"SYST"), (82, 28, 0, b"SWSI")])
        with self.assertRaises(ValueError):
            n.describe(b"SYST", b"\x01\x01")

    async def test_setup_chunks(self):
        data = b'{"version": 1}  '
        header = zlib.crc32(data).to_bytes(4, "big") + len(data).to_bytes(4, "big")
        for last in (b" ", b"X", b""):
            bed = FakeBed((14, b""), (2, header), (12, data[:15]), (13, last))
            if last == b" ":
                self.assertEqual(n.describe(b"SWSI", await n.read_key(bed, b"SWSI")),
                                 "Wi-Fi setup version 1")
            else:
                with self.assertRaises(ValueError):
                    await n.read_key(bed, b"SWSI")
            self.assertEqual([r[2] for r in bed.requests], [0, 2, 12, 13])
